import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MESSAGE, PROTOCOL, type EpicPart, type Passage } from 'kehikot-module-protocol'
import { createHash } from 'node:crypto'
import { StrictMode } from 'react'

import { parseLatex } from '../latex/parse.ts'
import { standIn } from '../src/api.ts'
import { keyOf } from '../src/pointed.ts'
import { rememberSaid } from '../src/remembered.ts'
import type { EditorProps } from '../src/editor/source-editor.tsx'
import type { PreviewProps } from '../src/pdf/pdf-view.tsx'
import { usePaper } from '../src/use-paper.ts'
import { Workspace } from '../src/workspace.tsx'
import { has, on, options, pane, press } from './menu.ts'

/**
 * The page under a focus, greeted and told over the real wire.
 *
 * `test/focus.test.ts` holds the arithmetic. This holds what the page DOES
 * with it, and it is driven the way a host drives it — a `kehikot.hello` and
 * then `kehikot.context` messages, parsed by the protocol's own client — and
 * not by handing the workspace a list, because the first thing that has to be
 * true is that `context.parts` reaches the page at all: this hook used to
 * read four fields off a context and return early on any context that named
 * the epic already on screen, which is every context a pick produces.
 *
 * The server is a fake `fetch` over a paper of three files, with every
 * request on record, so "a change of focus re-reads nothing" is a count.
 */

const PROJECT = '/tmp/project'
const EPIC = 'a-paper'
const DIR = `${PROJECT}/.kehikot/paper/${EPIC}`
const FILES = ['main.tex', 'chapters/design.tex', 'chapters/method.tex']
const TEXT: Record<string, string> = {
  'main.tex': ['\\documentclass{article}', '\\begin{document}', '\\section{Opening}', 'Said in main.', '\\input{chapters/design}', '\\input{chapters/method}', '\\end{document}', ''].join('\n'),
  'chapters/design.tex': ['\\section{Design}', 'The design is this.', '\\subsection{Seams}', 'A seam.', ''].join('\n'),
  'chapters/method.tex': ['\\section{Method}', 'The method is that.', ''].join('\n'),
}
/* Five pages: main prints 1 and 5, the design 2 and 3, the method 3 and 4. */
const MAP = {
  'main.tex': [{ page: 1, from: 1, to: 4 }, { page: 5, from: 7, to: 7 }],
  'chapters/design.tex': [{ page: 2, from: 1, to: 2 }, { page: 3, from: 3, to: 4 }],
  'chapters/method.tex': [{ page: 3, from: 1, to: 1 }, { page: 4, from: 2, to: 2 }],
}

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex')

interface Call {
  method: string
  path: string
  query: URLSearchParams
  body: Record<string, unknown> | null
}

let disk: Record<string, string>
let calls: Call[]
let built: string | null
let waiting: Record<string, unknown>[] = []
let autoOnHere = false
/** The files of another build the paper reports (#71), and the root each is of; none unless a test says. */
let otherBuild: { others: string[]; builds: Record<string, string> } | null = null
let lastPreview: PreviewProps | null
/** Everything the page posted to its host, in order. */
interface Asked {
  type?: string
  method?: string
  params?: { passage?: Passage | null; documents?: Passage[] }
}
let asks: Asked[]
const fetchWas = globalThis.fetch

const hashes = () => Object.fromEntries(FILES.map((file) => [file, hashOf(disk[file]!)]))
const paperNow = () => ({
  epic: EPIC,
  dir: DIR,
  title: null,
  author: null,
  blocks: FILES.flatMap((file) => parseLatex(disk[file]!, file).blocks.map((block) => ({ ...block, file }))),
  outline: [],
  files: FILES,
  hashes: hashes(),
  figures: [],
  ...(otherBuild ?? {}),
})
const buildNow = () => ({
  engine: 'tectonic',
  engines: ['tectonic'],
  how: '',
  running: false,
  last: built ? { ok: true, at: 1, ms: 2100, engine: 'tectonic', timedOut: false, problems: [], tail: '' } : null,
  pdf: built ? { id: built, at: 1, pages: 5, hashes: hashes(), map: MAP } : null,
})

function serve(path: string, query: URLSearchParams, body: Record<string, unknown> | null): [number, unknown] {
  /* 2.8.0: the page asks both in one (`/api/changes`); no tag, so every answer is news. */
  if (path === '/api/changes') return [200, { ...((serve('/api/proposals', query, body))[1] as object), ...((serve('/api/uncommitted', query, body))[1] as object), ok: true }]
  const file = String(query.get('file') ?? body?.file ?? 'main.tex')
  if (path === '/api/paper') return [200, { ok: true, paper: paperNow() }]
  if (path === '/api/source') return [200, { ok: true, source: disk[file], hash: hashOf(disk[file]!) }]
  if (path === '/api/build') return [200, { ok: true, build: buildNow() }]
  if (path === '/api/compile') {
    built = `build-${calls.filter((one) => one.path === '/api/compile').length}`
    return [200, { ok: true, build: buildNow() }]
  }
  if (path === '/api/proposals') return [200, { ok: true, proposals: waiting, auto: autoOnHere, jump: true, accepted: [], baseline: { mode: 'snapshot', says: 'compared with what you last accepted in Paper' }, untracked: [], said: '' }]
  if (path === '/api/review') {
    /* Kept, as the server keeps it: the page reads it back on its next ask (`/api/changes`). */
    if (body?.action === 'auto') autoOnHere = body.on === true
    return [200, { ok: true, proposals: [], auto: autoOnHere, jump: true, accepted: [], baseline: null, untracked: [] }]
  }
  if (path === '/api/uncommitted') return [200, { ok: true, standing: { at: 'nogit' }, hashes: hashes() }]
  if (path === '/api/file') {
    disk[file] = String(body?.text)
    return [200, { ok: true, hash: hashOf(disk[file]!), paper: paperNow(), proposals: [], said: '' }]
  }
  if (path === '/api/sync') {
    if (query.has('page')) return [200, { ok: true, found: { build: built, file: 'chapters/method.tex', line: 1 } }]
    const page = (MAP as Record<string, { page: number }[]>)[file]?.[0]?.page ?? 1
    /* As SyncTeX answers: a line of the preamble prints nothing and has no
       record of its own, so the answer for it is its nearest neighbour and
       says so — which the page does not draw for a caret. Every other line has
       one. The caret a paper opens with is on `\documentclass`. */
    const line = Number(query.get('line'))
    const exact = line > disk[file]!.split('\n').indexOf('\\begin{document}')
    return [200, { ok: true, found: { build: built, exact, line, rects: [{ page, x: 10, y: 20, w: 30, h: 8 }] } }]
  }
  return [404, { ok: false, error: `no ${path} in this test` }]
}

function Textarea(props: EditorProps) {
  return (
    <textarea
      aria-label="LaTeX source"
      value={props.value}
      data-mark={props.mark ? `${props.mark.from}-${props.mark.to}` : ''}
      onChange={(event) => props.onChange(event.target.value)}
    />
  )
}

function Stub(props: PreviewProps) {
  lastPreview = props
  return <div data-testid="preview" data-pages={props.pages ? props.pages.join(',') : 'all'} />
}

/** The page as a host frames it: the wire hook listening, and the workspace once there is a paper. */
function Framed() {
  const wire = usePaper(true)
  if (wire.sight.at !== 'reading') return <p data-testid="sight">{wire.sight.at}</p>
  return (
    <>
      <Workspace paper={wire.sight.paper} wire={wire} editor={Textarea} preview={Stub} saveDelay={15} settle={5} />
      <p data-testid="said">{wire.said}</p>
    </>
  )
}

/** A host, as far as a page can tell: something that greets it and sends contexts. */
function host() {
  const source = { postMessage: (data: Asked) => void asks.push(data) }
  const post = (data: unknown) => {
    const event = new MessageEvent('message', { data, origin: 'http://localhost:7777' })
    Object.defineProperty(event, 'source', { value: source })
    act(() => {
      window.dispatchEvent(event)
    })
  }
  const context = (parts: EpicPart[], passage: Passage | null = null) => ({
    epic: EPIC,
    project: 'project',
    projectPath: PROJECT,
    theme: 'light',
    selection: [],
    parts,
    passage,
  })
  return {
    post,
    greet: (parts: EpicPart[] = [], passage: Passage | null = null) =>
      post({ type: MESSAGE.HELLO, protocol: PROTOCOL, session: 's', context: context(parts, passage), state: null }),
    context: (parts: EpicPart[], passage: Passage | null = null) => post({ type: MESSAGE.CONTEXT, protocol: PROTOCOL, ...context(parts, passage) }),
  }
}

const part = (id: string, heading: string, picked: boolean, files?: string[]): EpicPart => ({ id, heading, refs: [], picked, ...(files ? { files } : {}) })
const PARTS = (...picked: string[]): EpicPart[] => [
  part('the-design', 'The design', picked.includes('the-design'), ['chapters/design.tex']),
  part('the-method', 'The method', picked.includes('the-method'), ['chapters/method.tex']),
  part('the-steps', 'Steps only', picked.includes('the-steps')),
]

/** What the line over the editor says, without the page's own menu at its end. */
const lineSays = () => {
  const line = document.querySelector('[data-editing]')!.cloneNode(true) as HTMLElement
  line.querySelector('[data-header-fallback]')?.remove()
  return line.textContent
}
/** The file the line over the editor says an edit is saved to. */
const openFile = () => document.querySelector('[data-editing]')?.getAttribute('data-editing')
/** The switch among the picked parts' files; empty when there is none to draw. */
const tabs = () => (has('file') ? options('file').map((one) => one.label) : [])
/** The files the section list is grouped by. */
const jumpFiles = () => options('section').filter((one) => one.id.startsWith('f')).map((one) => one.label)
const sectionOptions = () => options('section').filter((one) => one.id.startsWith('s')).map((one) => one.label.trim())
/** The rows this page used to put above and inside the paper about the picked parts. None is drawn any more. */
const notices = () => document.querySelectorAll('[data-focus], .paper-focus, [data-focus-note], [data-outside-file], [data-outside], [data-gap], .pdf-gap').length
/** Nothing drawn anywhere says a file or a page is outside the pick. */
const saysOutside = () => /outside|shown anyway/i.test(document.body.textContent ?? '') || [...document.querySelectorAll('[title], optgroup')].some((one) => /outside/i.test(`${one.getAttribute('title') ?? ''} ${one.getAttribute('label') ?? ''}`))
const pagesDrawn = () => screen.getByTestId('preview').getAttribute('data-pages')
const asked = (path: string) => calls.filter((one) => one.path === path).length
const editorText = () => (screen.getByLabelText('LaTeX source') as HTMLTextAreaElement).value

const framed = async (parts: EpicPart[] = [], passage: Passage | null = null) => {
  built = 'kept'
  const canvas = host()
  render(<Framed />)
  canvas.greet(parts, passage)
  await screen.findByLabelText('LaTeX source')
  await waitFor(() => expect(lastPreview).not.toBeNull())
  return canvas
}

beforeEach(() => {
  disk = { ...TEXT }
  calls = []
  asks = []
  waiting = []
  autoOnHere = false
  otherBuild = null
  built = null
  lastPreview = null
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:7870')
    const method = (init?.method ?? 'GET').toUpperCase()
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
    calls.push({ method, path: url.pathname, query: url.searchParams, body })
    const [status, answer] = serve(url.pathname, url.searchParams, body)
    return new Response(JSON.stringify(answer), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
})

afterEach(() => {
  cleanup()
  globalThis.fetch = fetchWas
  standIn(null)
})

describe('with nothing picked', () => {
  test('the page is what it was: every file, every section, every page, and no line about a focus', async () => {
    await framed(PARTS())
    /* No chapter picker of this page's own: not a dropdown of files, not a row of them. */
    expect(screen.queryByLabelText('File')).toBeNull()
    expect(tabs()).toEqual([])
    expect(openFile()).toBe('main.tex')
    /* …and, at its end, what the toolbar read out: the page. */
    expect(lineSays()).toBe('Editing main.texSavedp. 1/5')
    expect(screen.queryByRole('button', { name: 'Back to main.tex' })).toBeNull()
    /* Every file is one jump away, through the section list. */
    expect(jumpFiles()).toEqual(FILES)
    expect(sectionOptions()).toEqual(['Opening', 'Design', 'Seams', 'Method'])
    expect(notices()).toBe(0)
    /* The preview is not handed a list of pages at all. */
    expect(lastPreview!.pages).toBeUndefined()
  })

  test('and the same for a host that says nothing about parts', async () => {
    await framed([])
    expect(jumpFiles()).toEqual(FILES)
    expect(openFile()).toBe('main.tex')
    expect(notices()).toBe(0)
    expect(lastPreview!.pages).toBeUndefined()
  })
})

describe('a part is picked in the host’s bar', () => {
  test('the context reaches the page, and it narrows without reading the paper or compiling again', async () => {
    const canvas = await framed(PARTS())
    const before = { paper: asked('/api/paper'), compile: asked('/api/compile'), build: asked('/api/build'), source: asked('/api/source') }

    canvas.context(PARTS('the-design'))
    await waitFor(() => expect(pagesDrawn()).toBe('2,3'))
    /* The narrowed pages are the message: no line about the pick is drawn above the paper or in it. */
    expect(notices()).toBe(0)
    expect(document.body.textContent).not.toContain('Parts are picked')
    expect(document.querySelector('[data-no-pages]')).toBeNull()
    expect(asked('/api/paper')).toBe(before.paper)
    expect(asked('/api/compile')).toBe(before.compile)
    expect(asked('/api/build')).toBe(before.build)
    /* The one thing read is the part's own file, which the editor opened:
       one part ticked IS that part's file, with no second choice to make. */
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/design.tex']!))
    expect(openFile()).toBe('chapters/design.tex')
    /* At most that one: the column has read every file on opening, so the pick finds it already held. */
    expect(asked('/api/source')).toBeLessThanOrEqual(before.source + 1)
    /* One file is not a switch: no tabs, and no way back to a file outside the tick. */
    expect(tabs()).toEqual([])
    expect(screen.queryByRole('button', { name: 'Back to main.tex' })).toBeNull()
    /* One file offered: its sections alone, under no file's name. */
    expect(jumpFiles()).toEqual([])

    /* And clearing it puts everything back: the whole paper, and main.tex in the editor. */
    canvas.context(PARTS())
    await waitFor(() => expect(openFile()).toBe('main.tex'))
    expect(editorText()).toBe(TEXT['main.tex']!)
    expect(jumpFiles()).toEqual(FILES)
    expect(screen.getByTestId('preview').getAttribute('data-pages')).toBe('all')
  })

  test('several ticked are tabs of exactly those files, and a tab is how to move between them', async () => {
    const canvas = await framed(PARTS())
    canvas.context(PARTS('the-design', 'the-method'))
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/design.tex']!))
    expect(tabs()).toEqual(['design.tex', 'method.tex'])
    expect(on('file')).toBe('design.tex')
    /* main.tex is in no part, so it is not offered. */
    expect(jumpFiles()).toEqual(['chapters/design.tex', 'chapters/method.tex'])

    press('file', 'method.tex')
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/method.tex']!))
    expect(openFile()).toBe('chapters/method.tex')
    expect(on('file')).toBe('method.tex')
  })

  test('ticking a second part beside the one being read does not move the reader', async () => {
    const canvas = await framed(PARTS('the-method'))
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/method.tex']!))
    canvas.context(PARTS('the-design', 'the-method'))
    await waitFor(() => expect(tabs()).toEqual(['design.tex', 'method.tex']))
    expect(openFile()).toBe('chapters/method.tex')
    /* Unticking the one being read moves to what is still ticked. */
    canvas.context(PARTS('the-design'))
    await waitFor(() => expect(openFile()).toBe('chapters/design.tex'))
    expect(tabs()).toEqual([])
  })

  test('a context that says the same parts again redraws nothing', async () => {
    const canvas = await framed(PARTS('the-design'))
    /* Let the caret's own mark arrive first: that does redraw, and is not this. */
    await new Promise((done) => setTimeout(done, 40))
    const was = lastPreview!.pages
    canvas.context(PARTS('the-design'))
    await new Promise((done) => setTimeout(done, 20))
    expect(lastPreview!.pages).toBe(was)
  })

  test('the file being edited is in hand: it stays open, keeps what was typed and is saved, and nothing says it is outside the pick', async () => {
    const canvas = await framed(PARTS())
    const typed = TEXT['main.tex']!.replace('Said in main.', 'Said in main, and still being typed.')
    fireEvent.change(screen.getByLabelText('LaTeX source'), { target: { value: typed } })
    /* Before the save has gone out. */
    canvas.context(PARTS('the-design'))
    await waitFor(() => expect(pagesDrawn()).toBe('2,3'))

    expect(openFile()).toBe('main.tex')
    expect(editorText()).toBe(typed)
    /* It is the tab the person is standing on: last, and a tab like the other. */
    expect(tabs()).toEqual(['design.tex', 'main.tex'])
    expect(document.querySelector('[data-editing]')!.textContent).toContain('Editing main.tex')
    /* …and nothing says why: no row over the editor, no word on the tab, no slant. */
    expect(notices()).toBe(0)
    expect(saysOutside()).toBe(false)
    await waitFor(() => expect(disk['main.tex']).toBe(typed))

    /* Its own sections are still offered beside the focus's, while it is open. */
    expect(sectionOptions()).toEqual(['Opening', 'Design', 'Seams'])
    expect(jumpFiles()).toEqual(['main.tex', 'chapters/design.tex'])

    /* One press goes to the part — its tab; the file that was in hand then leaves. */
    press('file', 'design.tex')
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/design.tex']!))
    expect(tabs()).toEqual([])
    expect(openFile()).toBe('chapters/design.tex')
    expect(sectionOptions()).toEqual(['Design', 'Seams'])
  })

  test('and unsaved text is not lost when the ticks change twice under it', async () => {
    const canvas = await framed(PARTS('the-design'))
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/design.tex']!))
    const typed = TEXT['chapters/design.tex']!.replace('The design is this.', 'The design is this, mid-sentence')
    fireEvent.change(screen.getByLabelText('LaTeX source'), { target: { value: typed } })
    canvas.context(PARTS('the-method'))
    canvas.context(PARTS())
    await waitFor(() => expect(disk['chapters/design.tex']).toBe(typed))
    /* Still the file the hands are in, with what was typed. */
    expect(openFile()).toBe('chapters/design.tex')
    expect(editorText()).toBe(typed)
  })

  test('a paper OPENED under a focus starts on a file that is in it', async () => {
    await framed(PARTS('the-method'))
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/method.tex']!))
    expect(openFile()).toBe('chapters/method.tex')
    expect(tabs()).toEqual([])
    expect(screen.getByTestId('preview').getAttribute('data-pages')).toBe('3,4')
  })

  test('and it does as the page is really mounted, in StrictMode, where every effect runs twice', async () => {
    /* `main.tsx` mounts the page in StrictMode and Vite serves it unbuilt, so
       this is the mount a person gets. The second run of "a new paper starts
       on main.tex" used to win, because the choice below it was guarded to
       run once: a reload with a part ticked opened `main.tex`, marked outside. */
    built = 'kept'
    const canvas = host()
    render(
      <StrictMode>
        <Framed />
      </StrictMode>,
    )
    canvas.greet(PARTS('the-method'))
    await waitFor(() => expect(openFile()).toBe('chapters/method.tex'))
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/method.tex']!))
    expect(tabs()).toEqual([])
  })

  test('two parts are the union, and the shared sheet is drawn once', async () => {
    await framed(PARTS('the-design', 'the-method'))
    await waitFor(() => expect(screen.getByTestId('preview').getAttribute('data-pages')).toBe('2,3,4'))
    expect(notices()).toBe(0)
  })
})

describe('the one sentence about a pick: in the pane it emptied', () => {
  test('a picked part with no chapter: the empty pane says the protocol’s one sentence', async () => {
    await framed(PARTS('the-steps'))
    await waitFor(() => expect(pagesDrawn()).toBe(''))
    /* What follows is said of the page once it has come to rest, so the caret's
       own line is asked about and answered first: a mark there would put its
       page on screen, flagged, and "no page" would stop being true. The caret
       is on the preamble, which prints nothing, so there is none. */
    await waitFor(() => expect(asked('/api/sync')).toBe(1))
    await act(() => new Promise<void>((done) => setTimeout(done, 0)))
    expect(document.querySelector('[data-no-pages]')!.textContent).toBe('No page is in the picked part.')
    expect(document.querySelectorAll('[data-no-pages]')).toHaveLength(1)
    expect(notices()).toBe(0)
    /* The source is not taken away: the file that was open is still there. */
    expect(openFile()).toBe('main.tex')
    expect(jumpFiles()).toEqual([])
    expect(editorText()).toBe(TEXT['main.tex']!)
  })

  test('a picked part naming only a file the paper does not include: the empty pane names it', async () => {
    await framed([part('the-design', 'The design', true, ['chapters/desing.tex'])])
    await waitFor(() => expect(document.querySelector('[data-no-pages]')).not.toBeNull())
    expect(document.querySelector('[data-no-pages]')!.textContent).toBe(
      'No page of this paper is in the picked part: it names chapters/desing.tex, which main.tex does not include.',
    )
    expect(notices()).toBe(0)
  })
})

describe('a pointer from another module, at a passage in a file no picked part has', () => {
  test('still arrives: the file is opened and marked, its page is drawn, and nothing says it is outside the pick', async () => {
    const canvas = await framed(PARTS('the-design'))
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/design.tex']!))
    const from = Buffer.from(TEXT['chapters/method.tex']!).indexOf('The method')
    const passage: Passage = { path: `${DIR}/chapters/method.tex`, page: 3, from, to: from + 10, quoted: 'The method', section: null }

    canvas.context(PARTS('the-design'), passage)
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/method.tex']!))
    await waitFor(() => expect(screen.getByLabelText('LaTeX source').getAttribute('data-mark')).toBe(`${from}-${from + 10}`))
    expect(screen.getByTestId('said').textContent).toBe(
      'Something pointed at chapters/method.tex, bytes 17–27. It is marked in the source.',
    )
    expect(tabs()).toEqual(['design.tex', 'method.tex'])
    expect(saysOutside()).toBe(false)
    expect(openFile()).toBe('chapters/method.tex')
    /* The fake SyncTeX puts a line of the method on page 3, which the design
       shares: nothing to add. A passage on a page of its own has that page drawn: it is in hand. */
    await waitFor(() => expect(lastPreview!.marks.length).toBeGreaterThan(0))
    expect(screen.getByTestId('preview').getAttribute('data-pages')).toBe('2,3')

    const main = Buffer.from(TEXT['main.tex']!).indexOf('Said in main.')
    canvas.context(PARTS('the-design'), { path: `${DIR}/main.tex`, page: 1, from: main, to: main + 4, quoted: 'Said', section: null })
    await waitFor(() => expect(editorText()).toBe(TEXT['main.tex']!))
    await waitFor(() => expect(screen.getByTestId('preview').getAttribute('data-pages')).toBe('1,2,3'))
    expect(saysOutside()).toBe(false)
    expect(notices()).toBe(0)
  })

  test('with nothing picked the sentence is the one it always was', async () => {
    const canvas = await framed(PARTS())
    const from = Buffer.from(TEXT['chapters/method.tex']!).indexOf('The method')
    canvas.context(PARTS(), { path: `${DIR}/chapters/method.tex`, page: 3, from, to: from + 10, quoted: 'The method', section: null })
    await waitFor(() => expect(screen.getByTestId('said').textContent).toBe('Something pointed at chapters/method.tex, bytes 17–27. It is marked in the source.'))
  })
})

describe('the passage the canvas holds, by this page’s own rule for “the same”', () => {
  test('one whose section ends somewhere else is the one it was, and any other difference is another passage', async () => {
    const seen: { passage: Passage | null } = { passage: null }
    function Probe() {
      seen.passage = usePaper(true).pointed
      return null
    }
    const canvas = host()
    render(<Probe />)
    canvas.greet()
    const said = (over: Partial<Passage> = {}, section: Passage['section'] = { title: 'Method', from: 0, to: 40 }): Passage => ({
      path: `${DIR}/chapters/method.tex`, page: 3, from: 17, to: 27, quoted: 'The method', section, ...over,
    })
    canvas.context([], said())
    const first = seen.passage!
    expect(first).toEqual(said())

    /* Typing moves the end of the section the caret is in, and the host says
       it back: the same passage, and the same object, so nothing redraws. */
    canvas.context([], said({}, { title: 'Method', from: 0, to: 41 }))
    expect(seen.passage).toBe(first)
    canvas.context([], said())
    expect(seen.passage).toBe(first)

    for (const other of [
      said({}, { title: 'Method', from: 1, to: 40 }),
      said({}, { title: 'Results', from: 0, to: 40 }),
      said({}, null),
      said({ to: 28 }),
      said({ from: 16 }),
      said({ page: 4 }),
      said({ quoted: 'The methods' }),
      said({ path: `${DIR}/chapters/design.tex` }),
    ]) {
      canvas.context([], other)
      expect(seen.passage).not.toBe(first)
      expect(seen.passage).toEqual(other)
      canvas.context([], said())
      expect(seen.passage).toEqual(said())
    }
    canvas.context([], null)
    expect(seen.passage).toBeNull()
    await waitFor(() => expect(asked('/api/paper')).toBe(1))
  })
})

describe('the whole paper, with nothing picked', () => {
  test('a press in the PDF opens the file that printed it, and one small press goes back to main.tex', async () => {
    await framed(PARTS())
    expect(openFile()).toBe('main.tex')
    /* The fake SyncTeX answers the method, line 1. */
    lastPreview!.onPoint({ page: 3, x: 1, y: 1, word: null })
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/method.tex']!))
    /* Which file an edit is now saved to is said over the text. */
    expect(openFile()).toBe('chapters/method.tex')
    expect(lineSays()).toBe('← main.texEditing chapters/method.texSavedMethodp. 3/5')
    expect(tabs()).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: 'Back to main.tex' }))
    await waitFor(() => expect(editorText()).toBe(TEXT['main.tex']!))
    expect(openFile()).toBe('main.tex')
    expect(screen.queryByRole('button', { name: 'Back to main.tex' })).toBeNull()
  })

  test('an edit made after such a press is saved to the file the line names, and to no other', async () => {
    await framed(PARTS())
    lastPreview!.onPoint({ page: 3, x: 1, y: 1, word: null })
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/method.tex']!))
    const typed = TEXT['chapters/method.tex']!.replace('that.', 'that, edited.')
    fireEvent.change(screen.getByLabelText('LaTeX source'), { target: { value: typed } })
    await waitFor(() => expect(disk['chapters/method.tex']).toBe(typed))
    expect(disk['main.tex']).toBe(TEXT['main.tex']!)
    expect(document.querySelector('[data-editing]')!.textContent).toContain('Editing chapters/method.tex')
  })

  test('a section of any file is one jump away', async () => {
    await framed(PARTS())
    press('section', 'Seams')
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/design.tex']!))
    expect(openFile()).toBe('chapters/design.tex')
  })
})

describe('a press on a sheet two files share', () => {
  test('lands in the file it came from even when no picked part has that file: it is then the one in hand, with its tab', async () => {
    await framed(PARTS('the-design'))
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/design.tex']!))
    /* Page 3 is the design's and the method's; the fake SyncTeX answers the method. */
    lastPreview!.onPoint({ page: 3, x: 1, y: 1, word: null })
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/method.tex']!))
    expect(tabs()).toEqual(['design.tex', 'method.tex'])
    expect(notices()).toBe(0)
    expect(saysOutside()).toBe(false)
  })
})

describe('what the page says to the canvas when the ticks change', () => {
  /** The passages this page asked the host to hold, in order, by the file each names. */
  const pointedAt = () =>
    asks.filter((one) => one.method === 'passage.set').map((one) => one.params?.passage?.path.replace(`${DIR}/`, '') ?? null)
  /** Each time it said which files it is showing. */
  const shows = () =>
    asks.filter((one) => one.method === 'showing.set').map((one) => (one.params?.documents ?? []).map((doc) => doc.path.replace(`${DIR}/`, '')))
  const settled = () => new Promise((done) => setTimeout(done, 260))
  /** A passage a note, a question or a slide would point at: somebody else's. */
  const theirs = (file: string, from: number, to: number): Passage => ({ path: `${DIR}/${file}`, page: null, from, to, quoted: '', section: null })

  test('a tick says the passage of the file it opened, and the files of the picked parts', async () => {
    const canvas = await framed(PARTS())
    await waitFor(() => expect(pointedAt().at(-1)).toBe('main.tex'))
    /* Nothing ticked is the whole paper, main.tex first — not the one file the caret is in. */
    expect(shows().at(-1)).toEqual(FILES)
    expect(asks.find((one) => one.method === 'showing.set')!.params!.documents![0]).toEqual({ path: `${DIR}/main.tex`, page: null, section: null, from: null, to: null, quoted: '' })

    canvas.context(PARTS('the-design'))
    await waitFor(() => expect(pointedAt().at(-1)).toBe('chapters/design.tex'))
    expect(shows().at(-1)).toEqual(['chapters/design.tex'])

    /* A second part beside it does not move the editor, and the canvas is told both files. */
    canvas.context(PARTS('the-design', 'the-method'))
    await waitFor(() => expect(shows().at(-1)).toEqual(['chapters/design.tex', 'chapters/method.tex']))
    expect(openFile()).toBe('chapters/design.tex')

    /* A part that owns no file of the paper shows none of it. */
    canvas.context(PARTS('the-steps'))
    await waitFor(() => expect(shows().at(-1)).toEqual([]))

    canvas.context(PARTS())
    await waitFor(() => expect(shows().at(-1)).toEqual(FILES))
    await waitFor(() => expect(pointedAt().at(-1)).toBe('main.tex'))
  })

  test('quiet after somebody else’s passage, a tick ends the quiet: the new file is said', async () => {
    const canvas = await framed(PARTS())
    await waitFor(() => expect(pointedAt().at(-1)).toBe('main.tex'))
    /* A note is pressed in another container: this page walks to it and says nothing of its own. */
    const pressed = theirs('chapters/method.tex', 17, 23)
    canvas.context(PARTS(), pressed)
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/method.tex']!))
    await settled()
    expect(pointedAt().at(-1)).toBe('main.tex')

    /* The host goes on holding their passage; nobody touches this page; a part is ticked. */
    canvas.context(PARTS('the-design'), pressed)
    await waitFor(() => expect(openFile()).toBe('chapters/design.tex'))
    await waitFor(() => expect(pointedAt().at(-1)).toBe('chapters/design.tex'))
    expect(asks.filter((one) => one.method === 'passage.set').at(-1)!.params!.passage).toMatchObject({ from: null, to: null, quoted: '' })
  })

  test('and when the tick leaves the editor on the file it was walked to, that file is said all the same', async () => {
    const canvas = await framed(PARTS())
    await waitFor(() => expect(pointedAt().at(-1)).toBe('main.tex'))
    const pressed = theirs('chapters/method.tex', 17, 23)
    canvas.context(PARTS(), pressed)
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/method.tex']!))
    await settled()
    const before = pointedAt().length

    canvas.context(PARTS('the-method'), pressed)
    await waitFor(() => expect(pointedAt().length).toBe(before + 1))
    expect(pointedAt().at(-1)).toBe('chapters/method.tex')
    expect(openFile()).toBe('chapters/method.tex')
    /* Its own place — the file, with no range — in place of the note's. */
    expect(asks.filter((one) => one.method === 'passage.set').at(-1)!.params!.passage).toMatchObject({ from: null, to: null })
  })

  test('the file the editor is on is said first, and going to another file is one message', async () => {
    await framed(PARTS())
    await waitFor(() => expect(shows().at(-1)).toEqual(FILES))
    const before = shows().length
    /* A section of the design chapter is picked in this page's own list: the editor opens that file. */
    press('section', 's1')
    await waitFor(() => expect(openFile()).toBe('chapters/design.tex'))
    await waitFor(() => expect(shows().at(-1)).toEqual(['chapters/design.tex', 'main.tex', 'chapters/method.tex']))
    await settled()
    expect(shows().length).toBe(before + 1)
  })

  test('typing and saving say nothing about which files are shown', async () => {
    await framed(PARTS())
    await waitFor(() => expect(shows().at(-1)).toEqual(FILES))
    const before = shows().length
    for (const more of ['a', 'ab', 'abc']) {
      fireEvent.change(screen.getByLabelText('LaTeX source'), { target: { value: TEXT['main.tex']!.replace('Said in main.', `Said in main. ${more}`) } })
      await new Promise((done) => setTimeout(done, 40))
    }
    await waitFor(() => expect(disk['main.tex']).toContain('Said in main. abc'))
    await settled()
    expect(asked('/api/file')).toBeGreaterThan(0)
    expect(shows().length).toBe(before)
  })

  test('its own passage coming back after a reload is its own: not walked to, not marked, not a reason to go quiet', async () => {
    /* What the page said before it was reloaded, which the host still holds and greets it with. */
    const own: Passage = { path: `${DIR}/chapters/design.tex`, page: 2, from: null, to: null, quoted: '', section: { title: 'Design', from: 0, to: 36 } }
    standIn(PROJECT)
    rememberSaid(PROJECT, EPIC, keyOf(own))
    const canvas = await framed(PARTS(), own)
    await settled()
    expect(openFile()).toBe('main.tex')
    expect(screen.getByTestId('said').textContent).toBe('')
    /* And it speaks when a tick moves it, as a page that was never reloaded does. */
    canvas.context(PARTS('the-method'), own)
    await waitFor(() => expect(pointedAt().at(-1)).toBe('chapters/method.tex'))
  })

  test('the same passage from somebody else is theirs: walked to and said', async () => {
    const section: Passage = { path: `${DIR}/chapters/design.tex`, page: null, from: null, to: null, quoted: '', section: { title: 'Design', from: null, to: null } }
    await framed(PARTS(), section)
    await waitFor(() => expect(openFile()).toBe('chapters/design.tex'))
    expect(screen.getByTestId('said').textContent).toContain('Something pointed at the section “Design”')
  })

  /** Every passage this page asked the host to hold, whole. */
  const passages = () => asks.filter((one) => one.method === 'passage.set').map((one) => one.params?.passage ?? null)
  const mark = () => (screen.getByLabelText('LaTeX source') as HTMLTextAreaElement).dataset.mark

  test('quiet after somebody else’s passage, a wheel in the page ends it: the place on screen is said once, and their mark comes down', async () => {
    const canvas = await framed(PARTS())
    await waitFor(() => expect(pointedAt().at(-1)).toBe('main.tex'))
    const pressed = theirs('chapters/method.tex', 17, 23)
    canvas.context(PARTS(), pressed)
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/method.tex']!))
    await waitFor(() => expect(mark()).toBe('17-23'))
    await settled()
    const before = passages().length
    expect(pointedAt().at(-1)).toBe('main.tex')

    /* The person scrolls. No caret moves, no file changes: nothing about this page's own passage is different. */
    fireEvent.wheel(window)
    await waitFor(() => expect(passages().length).toBe(before + 1))
    /* Where the page IS — the place it was walked to, as a section and with no range — and not the caret's,
       which the walk left at the top of the file. The page is the one the mark is drawn on. */
    const own = passages().at(-1)!
    expect(own).toMatchObject({ path: `${DIR}/chapters/method.tex`, page: 3, from: null, to: null, quoted: '', section: { title: 'Method' } })

    /* The host holds that now and says so: the mark and the sentence about being pointed here go. */
    canvas.context(PARTS(), own)
    await waitFor(() => expect(mark()).toBe(''))
    expect(screen.getByTestId('said').textContent).toBe('')
    /* One message for the gesture, not one per wheel, and the place is not said a second time for the mark coming down. */
    fireEvent.wheel(window)
    fireEvent.wheel(window)
    await settled()
    expect(passages().length).toBe(before + 1)
    expect(openFile()).toBe('chapters/method.tex')
  })

  test('and it is said even when it is the very place this page last said', async () => {
    const canvas = await framed(PARTS('the-method'))
    await waitFor(() => expect(pointedAt().at(-1)).toBe('chapters/method.tex'))
    const was = passages().at(-1)!
    /* A note in the section the caret is already under: walking to it changes nothing this page would say. */
    const pressed = theirs('chapters/method.tex', 0, 16)
    canvas.context(PARTS('the-method'), pressed)
    await waitFor(() => expect(mark()).toBe('0-16'))
    await settled()
    const before = passages().length

    fireEvent.keyDown(window, { key: 'Shift' })
    await waitFor(() => expect(passages().length).toBe(before + 1))
    expect(passages().at(-1)).toEqual(was)
  })

  test('its own older pointing handed back after a walk — a kehikko without the neighbour — is not walked to: where it is now is said, once', async () => {
    const canvas = await framed(PARTS('the-design'))
    await waitFor(() => expect(pointedAt().at(-1)).toBe('chapters/design.tex'))
    const older = passages().at(-1)!
    expect(older.section).toMatchObject({ title: 'Design' })
    /* A note is pressed next door: this page walks to the method chapter and says nothing. */
    canvas.context(PARTS('the-design'), theirs('chapters/method.tex', 17, 23))
    await waitFor(() => expect(editorText()).toBe(TEXT['chapters/method.tex']!))
    await settled()
    const before = passages().length

    /* The other kehikko: the host has only what this page last said itself. */
    canvas.context(PARTS('the-design'), older)
    await waitFor(() => expect(passages().length).toBe(before + 1))
    expect(openFile()).toBe('chapters/method.tex')
    expect(mark()).toBe('')
    const now = passages().at(-1)!
    expect(now).toMatchObject({ path: `${DIR}/chapters/method.tex`, from: null, to: null })
    /* It comes back, and that is the end of it: no second message, no walk. */
    canvas.context(PARTS('the-design'), now)
    await settled()
    await settled()
    expect(passages().length).toBe(before + 1)
    expect(openFile()).toBe('chapters/method.tex')
  })

  test('a gesture while nothing of anybody else’s is on screen says nothing', async () => {
    await framed(PARTS())
    await waitFor(() => expect(pointedAt().at(-1)).toBe('main.tex'))
    await settled()
    const before = passages().length
    fireEvent.wheel(window)
    fireEvent.keyDown(window, { key: 'a' })
    fireEvent.pointerDown(window)
    await settled()
    expect(passages().length).toBe(before)
  })
})

/**
 * The header: what this page declares for the container's own row, and what a
 * press from the host does. Driven as a host drives it — `kehikot.header` read
 * off what the page posts, `kehikot.press` posted to it.
 */
describe('the header the host draws', () => {
  interface Declared {
    type?: string
    items?: { id: string; kind: string; value?: string; checked?: boolean; state?: string; agents?: boolean; confirm?: boolean; tool?: string; options?: { id: string; label: string }[] }[]
  }
  const headers = () => (asks as Declared[]).filter((one) => one.type === MESSAGE.HEADER)
  const declared = (id: string) => headers().at(-1)?.items?.find((one) => one.id === id)
  const pressed = () => (asks as { type?: string; id?: string; ok?: boolean; why?: string }[]).filter((one) => one.type === MESSAGE.PRESSED)
  let n = 0
  const send = (canvas: ReturnType<typeof host>, item: string, value?: string | boolean) => {
    n += 1
    canvas.post({ type: MESSAGE.PRESS, protocol: PROTOCOL, id: `press-${n}`, item, ...(value === undefined ? {} : { value }) })
    return `press-${n}`
  }
  const settled = () => act(() => new Promise<void>((done) => setTimeout(done, 120)))
  beforeEach(() => window.localStorage.clear())

  test('the items are declared whole, and a toolbar is not drawn', async () => {
    await framed(PARTS())
    await waitFor(() => expect(declared('compile')).toBeDefined())
    expect(headers().at(-1)!.items!.map((one) => `${one.kind} ${one.id}`)).toEqual([
      'switch pane',
      'toggle auto',
      'toggle jump',
      'toggle clean',
      'toggle log',
      'go section',
      'run compile',
      'run reveal',
      'run sg-prev',
      'run sg-next',
      'run sg-accept',
      'run sg-reject',
      'run sg-edit',
      'run sg-baseline',
    ])
    expect(declared('pane')!.value).toBe('source')
    /* Compile is the one an agent may press; nothing else says so, and a confirmed run could not. */
    expect(headers().at(-1)!.items!.filter((one) => one.agents).map((one) => one.id)).toEqual(['compile'])
    expect(declared('section')!.options!.map((one) => one.label.trim())).toEqual(['main.tex', 'Opening', 'chapters/design.tex', 'Design', 'Seams', 'chapters/method.tex', 'Method'])
    /* No row of controls in the page: no tab, no select, no Compile button. */
    expect(document.querySelectorAll('.workspace > header, [role="tablist"], [role="tab"]').length).toBe(0)
    expect(screen.queryByRole('button', { name: 'Compile' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Show in PDF' })).toBeNull()
  })

  test('a press is taken, does what the control did, and the header says the new state', async () => {
    const canvas = await framed(PARTS())
    await waitFor(() => expect(declared('compile')).toBeDefined())
    const id = send(canvas, 'pane', 'pdf')
    await waitFor(() => expect(pressed().find((one) => one.id === id)).toMatchObject({ ok: true }))
    expect(pane()).toBe('pdf')
    await waitFor(() => expect(declared('pane')!.value).toBe('pdf'))

    send(canvas, 'section', 's1')
    await waitFor(() => expect(openFile()).toBe('chapters/design.tex'))
    expect(pane()).toBe('source')

    const compiles = asked('/api/compile')
    send(canvas, 'compile')
    await waitFor(() => expect(asked('/api/compile')).toBe(compiles + 1))

    send(canvas, 'auto', true)
    await waitFor(() => expect(declared('auto')!.checked).toBe(true))
    /* The state wanted, not "flip": said twice, it changes nothing. */
    send(canvas, 'auto', true)
    await settled()
    expect(declared('auto')!.checked).toBe(true)
    send(canvas, 'auto', false)
    await waitFor(() => expect(declared('auto')!.checked).toBe(false))
  })

  test('a press the header does not offer is refused with a sentence, and never reaches the page', async () => {
    const canvas = await framed(PARTS())
    await waitFor(() => expect(declared('compile')).toBeDefined())
    const id = send(canvas, 'section', 's99')
    await waitFor(() => expect(pressed().find((one) => one.id === id)).toMatchObject({ ok: false }))
    expect(openFile()).toBe('main.tex')
  })

  test('typing declares nothing: not one header message for a line of keys', async () => {
    await framed(PARTS())
    await waitFor(() => expect(declared('compile')).toBeDefined())
    await settled()
    const before = headers().length
    const editor = screen.getByLabelText('LaTeX source') as HTMLTextAreaElement
    let text = editor.value
    for (const key of 'fourteen keys.') {
      text = text.replace('\n\\input{chapters/design}', `${key}\n\\input{chapters/design}`)
      fireEvent.change(editor, { target: { value: text } })
    }
    expect(editor.value).toContain('fourteen keys.')
    expect(headers().length).toBe(before)
  })

  test('the page’s own control is there until a host presses, and gone from then on — also after a reload', async () => {
    const canvas = await framed(PARTS())
    await waitFor(() => expect(declared('compile')).toBeDefined())
    expect(document.querySelector('[data-header-fallback]')).not.toBeNull()
    send(canvas, 'pane', 'pdf')
    await waitFor(() => expect(document.querySelector('[data-header-fallback]')).toBeNull())
    cleanup()
    await framed(PARTS())
    expect(document.querySelector('[data-header-fallback]')).toBeNull()
  })

  test('the picked parts’ files are a switch, on the file that is open', async () => {
    const canvas = await framed(PARTS())
    canvas.context(PARTS('the-design', 'the-method'))
    await waitFor(() => expect(declared('file')?.options?.map((one) => one.label)).toEqual(['design.tex', 'method.tex']))
    expect(declared('file')!.value).toBe('t0')
    send(canvas, 'file', 't1')
    await waitFor(() => expect(openFile()).toBe('chapters/method.tex'))
    await waitFor(() => expect(declared('file')!.value).toBe('t1'))
  })
})

/**
 * The footer: what is going on now, declared to a host that says it draws one
 * (`hello.footer`, 2.38.0), and the page's own line over the editor otherwise.
 */
describe('the footer the host draws', () => {
  interface Declared {
    type?: string
    items?: { id: string; kind: string; text?: string; label?: string }[]
  }
  const sent = (type: string) => (asks as Declared[]).filter((one) => one.type === type)
  const footer = () => sent(MESSAGE.FOOTER).at(-1)?.items ?? null
  const footed = (id: string) => footer()?.find((one) => one.id === id)
  const headed = (id: string) => sent(MESSAGE.HEADER).at(-1)?.items?.find((one) => one.id === id)
  const pressed = () => (asks as { type?: string; id?: string; ok?: boolean }[]).filter((one) => one.type === MESSAGE.PRESSED)
  let n = 0
  const send = (canvas: ReturnType<typeof host>, item: string, value?: string, place?: 'footer') => {
    n += 1
    canvas.post({ type: MESSAGE.PRESS, protocol: PROTOCOL, id: `foot-${n}`, item, ...(value === undefined ? {} : { value }), ...(place ? { place } : {}) })
    return `foot-${n}`
  }
  const greeted = async (facts: { header?: boolean; footer?: boolean }) => {
    built = 'kept'
    const canvas = host()
    render(<Framed />)
    canvas.post({ type: MESSAGE.HELLO, protocol: PROTOCOL, session: 's', context: { epic: EPIC, project: 'project', projectPath: PROJECT, theme: 'light', selection: [], parts: PARTS(), passage: null }, state: null, ...facts })
    await screen.findByLabelText('LaTeX source')
    await waitFor(() => expect(lastPreview).not.toBeNull())
    return canvas
  }

  test('a host that draws it is told the line over the editor, and the page draws none of it', async () => {
    await greeted({ header: true, footer: true })
    await waitFor(() => expect(footed('file')?.text).toBe('main.tex'))
    expect(footed('saved')?.text).toBe('Saved')
    expect(document.querySelector('[data-editing]')).toBeNull()
    /* The readouts left the header: the walk and the comparison are the footer's now. */
    await waitFor(() => expect(headed('compile')).toBeDefined())
    expect(headed('sg-prev')).toBeUndefined()
    expect(headed('sg-next')).toBeUndefined()
    expect(headed('sg-baseline')).toBeUndefined()
  })

  test('"← main.tex" in the footer goes back from the file it names', async () => {
    const canvas = await greeted({ header: true, footer: true })
    await waitFor(() => expect(headed('section')).toBeDefined())
    send(canvas, 'section', 's1')
    await waitFor(() => expect(footed('file')?.text).toBe('chapters/design.tex'))
    expect(footed('main')?.label).toBe('← main.tex')
    const id = send(canvas, 'main', undefined, 'footer')
    await waitFor(() => expect(pressed().find((one) => one.id === id)).toMatchObject({ ok: true }))
    await waitFor(() => expect(footed('file')?.text).toBe('main.tex'))
    expect(footed('main')).toBeUndefined()
  })

  test('a host that does not draw it is told nothing, and the page draws its line as before', async () => {
    await greeted({ header: true, footer: false })
    await waitFor(() => expect(headed('compile')).toBeDefined())
    expect(sent(MESSAGE.FOOTER)).toEqual([])
    expect(openFile()).toBe('main.tex')
    expect(headed('sg-prev')).toBeDefined()
  })

  test('an older host, which says nothing of a footer, is told nothing either', async () => {
    await framed(PARTS())
    await waitFor(() => expect(headed('compile')).toBeDefined())
    expect(sent(MESSAGE.FOOTER)).toEqual([])
    expect(openFile()).toBe('main.tex')
  })
})

describe('the list of every change', () => {
  test('has those in the files shown, follows the pick, and says nothing of it but where it leaves none', async () => {
    const change = (id: string, file: string) => ({ id, file, from: 1, to: 3, text: 'old', was_text: 'new', was: 'h', why: '', by: 'changed on disk', at: 1, kind: 'disk' })
    waiting = [change('d-1', 'main.tex'), change('d-2', 'main.tex'), change('d-3', 'chapters/design.tex')]
    const canvas = await framed(PARTS())
    canvas.post({ type: MESSAGE.PRESS, protocol: PROTOCOL, id: 'press-list', item: 'pane', value: 'changes' })
    const rows = () => [...document.querySelectorAll('[data-change-row]')].map((el) => el.getAttribute('data-change-row'))
    await waitFor(() => expect(rows().sort()).toEqual(['d-1', 'd-2', 'd-3']))
    canvas.context(PARTS('the-design'))
    await waitFor(() => expect(rows()).toEqual(['d-3']))
    expect(document.querySelector('[data-changes-count]')!.textContent).toBe('1 change')
    expect(saysOutside()).toBe(false)
    canvas.context(PARTS('the-method'))
    await waitFor(() => expect(rows()).toEqual([]))
    expect(document.querySelector('[data-changes-count]')!.textContent).toBe('No change is waiting in the files shown.')
    expect(saysOutside()).toBe(false)
    canvas.context(PARTS())
    await waitFor(() => expect(rows()).toHaveLength(3))
  })

  test('a change to a file of another build is listed and walked whatever is picked, and its row says which build', async () => {
    /* The abstracts a submission's main_tuni.tex loads: no part holds them, and main.tex does not print them. */
    otherBuild = { others: ['abstract_en.tex', 'main_tuni.tex'], builds: { 'abstract_en.tex': 'main_tuni.tex', 'main_tuni.tex': 'main_tuni.tex' } }
    disk['abstract_en.tex'] = 'The abstract.\n'
    disk['main_tuni.tex'] = '\\documentclass{tuni}\n\\abstract{abstract_en}\n'
    const change = (id: string, file: string) => ({ id, file, from: 1, to: 3, text: 'old', was_text: 'new', was: 'h', why: '', by: 'changed on disk', at: 1, kind: 'disk' })
    waiting = [change('d-1', 'main.tex'), change('d-3', 'chapters/design.tex'), change('a-1', 'abstract_en.tex'), change('a-2', 'abstract_en.tex')]
    const canvas = await framed(PARTS())
    canvas.post({ type: MESSAGE.PRESS, protocol: PROTOCOL, id: 'press-list', item: 'pane', value: 'changes' })
    const rows = () => [...document.querySelectorAll('[data-change-row]')].map((el) => el.getAttribute('data-change-row'))
    /* The header as the host is told it. */
    const headed = (id: string) => (asks as { type?: string; items?: { id: string; label?: string }[] }[]).filter((one) => one.type === MESSAGE.HEADER).at(-1)?.items?.find((one) => one.id === id)
    const walk = () => headed('sg-next')?.label ?? ''
    await waitFor(() => expect(rows()).toEqual(['d-1', 'd-3', 'a-1', 'a-2']))
    const build = (id: string) => document.querySelector(`[data-change-row="${id}"] [data-change-build]`)
    expect(build('a-1')?.getAttribute('data-change-build')).toBe('main_tuni.tex')
    expect(build('a-1')?.textContent).toContain('not in the PDF shown')
    expect(build('d-3')).toBeNull()

    canvas.context(PARTS('the-design'))
    await waitFor(() => expect(rows()).toEqual(['d-3', 'a-1', 'a-2']))
    expect(document.querySelector('[data-changes-count]')!.textContent).toBe('3 changes')
    await waitFor(() => expect(walk()).toContain('3 waiting'))

    /* A part with no change of its own: the other build's are still there, not "none waiting". */
    canvas.context(PARTS('the-method'))
    await waitFor(() => expect(rows()).toEqual(['a-1', 'a-2']))
    expect(document.querySelector('[data-changes-count]')!.textContent).toBe('2 changes')
    await waitFor(() => expect(walk()).toContain('2 waiting'))
    expect(headed('sg-all')?.label).toContain('Accept all 2')
  })
})

describe('the host’s Inbox: what is waiting for the person', () => {
  const change = (id: string, file: string) => ({ id, file, from: 1, to: 3, text: 'old', was_text: 'new', was: 'h', why: '', by: 'changed on disk', at: 1, kind: 'disk' })
  const activity = () => {
    const sent = (asks as { method?: string; params?: { items?: { id: string; state: string; label: string; priority?: string; place?: { epic?: string; parts?: string[] } }[] } }[]).filter((one) => one.method === 'activity.set')
    return sent.at(-1)?.params?.items ?? null
  }

  test('one item per paper and file for the changes to review, never one per change', async () => {
    waiting = [change('d-1', 'main.tex'), change('d-2', 'main.tex'), change('d-3', 'chapters/design.tex')]
    await framed(PARTS())
    await waitFor(() => expect(activity()?.length).toBe(2))
    const items = activity()!
    expect(items.map((i) => i.label).sort()).toEqual(['1 change to review in chapters/design.tex', '2 changes to review in main.tex'])
    expect(items.every((i) => i.state === 'attention')).toBe(true)
    /* Waiting for an answer (protocol 1.7.0's ordinary priority); a failed compile is the urgent one. */
    expect(items.every((i) => i.priority === 'normal')).toBe(true)
    expect(new Set(items.map((i) => i.id)).size).toBe(2)
    expect(items.every((i) => i.place?.epic === EPIC)).toBe(true)
  })

  test('nothing is reported when none is waiting', async () => {
    await framed(PARTS())
    await new Promise((done) => setTimeout(done, 80))
    expect(activity() ?? []).toEqual([])
  })

  test('nothing is reported under Auto accept: nothing waits', async () => {
    autoOnHere = true
    waiting = [change('d-1', 'main.tex')]
    await framed(PARTS())
    await new Promise((done) => setTimeout(done, 80))
    expect(activity() ?? []).toEqual([])
  })
})
