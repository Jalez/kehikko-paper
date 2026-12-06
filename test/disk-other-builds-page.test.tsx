import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { MESSAGE, PROTOCOL, type EpicPart } from 'kehikot-module-protocol'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { TICKET, answerAt } from '../doors.ts'
import type { Proposal } from '../latex/propose.ts'
import { forgetAllProposals } from '../proposals.ts'
import { forgetReview } from '../review.ts'
import { standIn } from '../src/api.ts'
import { SourceEditor } from '../src/editor/source-editor.tsx'
import type { PreviewProps } from '../src/pdf/pdf-view.tsx'
import { usePaper } from '../src/use-paper.ts'
import { Workspace } from '../src/workspace.tsx'
import { press, row as item } from './menu.ts'

/**
 * Changes found ON DISK in a file of another build (#71): a standalone figure source in a subfolder,
 * `figures/fig_process.tex`, that starts its own `\documentclass{standalone}` and that `main.tex`
 * reaches only as a compiled PDF through `\includegraphics`. Somebody edits it directly; the server
 * lists the change as waiting (kind disk). The page shows it where it sits in the source, lists it,
 * walks to it and answers it — with nothing picked and with a part picked — and counts what the
 * server counts.
 */

const EPIC = 'thesis'
const MAIN = ['\\documentclass{article}', '\\usepackage{graphicx}', '\\begin{document}', '\\section{Method}', '\\input{chapters/method}', '\\end{document}', ''].join('\n')
const METHOD = ['The method chapter.', '\\begin{figure}', '\\includegraphics{figures/fig_process.pdf}', '\\caption{The process.}', '\\end{figure}', ''].join('\n')
const FIG = ['% fig_process.tex: standalone TikZ; the thesis includes the compiled PDF.', '\\documentclass[border=0pt]{standalone}', '\\usepackage{tikz}', '\\begin{document}', '\\begin{tikzpicture}', '\\node {Phase one};', '\\end{tikzpicture}', '\\end{document}', ''].join('\n')
const SLIDE = FIG.replace('fig_process.tex', 'fig_process_slide.tex').replace('Phase one', 'Slide phase')

let root = ''
let project = ''
let asks: { type?: string; items?: { id: string; label?: string }[] }[] = []
const fetchWas = globalThis.fetch
const paper = () => join(project, '.kehikot', 'paper', EPIC)
const write = (file: string, text: string) => {
  const at = join(paper(), file)
  mkdirSync(dirname(at), { recursive: true })
  writeFileSync(at, text)
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kehikko-paper-disk-builds-')))
  project = join(root, 'work')
  write('main.tex', MAIN)
  write('chapters/method.tex', METHOD)
  write('figures/fig_process.tex', FIG)
  write('figures/fig_process_slide.tex', SLIDE)
  forgetAllProposals()
  asks = []
  ;(window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL('http://127.0.0.1:7870/app')
  document.dispatchEvent = (event: Event) => (event.type === 'selectionchange' ? true : EventTarget.prototype.dispatchEvent.call(document, event))
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:7870')
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
    const method = (init?.method ?? 'GET').toUpperCase()
    if (url.pathname === '/api/build') return new Response(JSON.stringify({ ok: true, build: { engine: null, engines: [], how: '', running: false, last: null, pdf: null } }), { headers: { 'content-type': 'application/json' } })
    const reply = answerAt(method, url.pathname, url.searchParams, body, TICKET)
    return new Response(JSON.stringify(reply?.body ?? { ok: false }), { status: reply?.status ?? 404, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
})
afterEach(() => {
  cleanup()
  delete (document as { dispatchEvent?: unknown }).dispatchEvent
  globalThis.fetch = fetchWas
  standIn(null)
  forgetAllProposals()
  forgetReview(project, EPIC)
  rmSync(root, { recursive: true, force: true })
})

const pending = () => (answerAt('GET', '/api/proposals', new URLSearchParams({ epic: EPIC, project }), null)!.body as unknown as { proposals: Proposal[] }).proposals
const wait = (ms = 30) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })
const $ = (what: string) => document.querySelector<HTMLElement>(what)
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-change-row]')].map((el) => el.getAttribute('data-change-row'))
const source = () => [...document.querySelectorAll('.cm-content')].map((el) => el.textContent).join('\n')
const regions = () => [...document.querySelectorAll<HTMLElement>('[data-region]')].map((el) => el.getAttribute('data-region'))
const drawn = (id: string) => document.querySelector(`.cm-content [data-sugg-tag="${id}"]`) !== null

function Framed() {
  const wire = usePaper(true)
  if (wire.sight.at !== 'reading') return <p data-testid="sight">{wire.sight.at}</p>
  return <Workspace paper={wire.sight.paper} wire={wire} editor={SourceEditor} preview={(_: PreviewProps) => <div data-testid="preview" />} saveDelay={15} settle={5} />
}
const post = (data: unknown) => {
  const event = new MessageEvent('message', { data, origin: 'http://localhost:7777' })
  Object.defineProperty(event, 'source', { value: { postMessage: (one: (typeof asks)[number]) => void asks.push(one) } })
  act(() => {
    window.dispatchEvent(event)
  })
}
const context = (parts: EpicPart[]) => ({ epic: EPIC, project: 'project', projectPath: project, theme: 'light', selection: [], parts, passage: null })
const PARTS = (picked: boolean): EpicPart[] => [
  { id: 'method', heading: 'Method', refs: [], picked, files: ['chapters/method.tex'] },
  { id: 'other', heading: 'Other', refs: [], picked: false, files: ['chapters/other.tex'] },
]

/** The figure sources edited on disk after the baseline was taken: three places in two files. */
function editOnDisk(): Proposal[] {
  expect(pending()).toEqual([])
  write('figures/fig_process.tex', FIG.replace('Phase one', 'Phase one, revised').replace('\\end{tikzpicture}', '\\node {Phase two};\n\n\n\n\\end{tikzpicture}'))
  write('figures/fig_process_slide.tex', SLIDE.replace('Slide phase', 'Slide phase, revised'))
  const disk = pending()
  expect(disk.every((p) => p.kind === 'disk')).toBe(true)
  expect([...new Set(disk.map((p) => p.file))].sort()).toEqual(['figures/fig_process.tex', 'figures/fig_process_slide.tex'])
  return disk
}

for (const picked of [false, true]) {
  describe(`a change on disk to a standalone figure source, ${picked ? 'with a part picked' : 'with nothing picked'}`, () => {
    test('is drawn where it sits in the source, listed, counted as the server counts it, and can be answered', async () => {
      const disk = editOnDisk()
      const stops = new Set(disk.map((p) => p.group ?? p.id)).size
      render(<Framed />)
      post({ type: MESSAGE.HELLO, protocol: PROTOCOL, session: 's', context: context(PARTS(picked)), state: null })
      await waitFor(() => expect(source()).toMatch(/method chapter|section{Method}/))

      /* Counted as the server counts it. */
      await waitFor(() => expect(item('sg-next')?.textContent ?? '').toContain(`${stops} waiting`))

      /* In the source, without walking to it: each file a change waits on is laid out in the column, after
         main.tex's own (a test DOM mounts only the region in hand, so what is checked is that they are there). */
      await waitFor(() => expect(regions().slice(-2)).toEqual(['figures/fig_process.tex', 'figures/fig_process_slide.tex']))
      expect(regions()).toContain(picked ? 'chapters/method.tex' : 'main.tex')

      /* Walked to, it is drawn where it sits. */
      for (let i = 0; i < stops && !drawn(disk[0]!.id); i++) {
        press('sg-next')
        await wait(80)
      }
      await waitFor(() => expect(drawn(disk[0]!.id)).toBe(true))
      expect(source()).toContain('Phase one, revised')

      /* In the list of changes, every one, each saying which build its file is. */
      press('pane', 'changes')
      await waitFor(() => expect(rows().sort()).toEqual(disk.map((p) => p.id).sort()))
      expect($(`[data-change-row="${disk[0]!.id}"] [data-change-build]`)).not.toBeNull()

      /* Answered from the page: declining the slide's change puts the file back. */
      const slide = disk.find((p) => p.file === 'figures/fig_process_slide.tex')!
      const row = $(`[data-change-row="${slide.id}"]`)!
      const decline = [...row.querySelectorAll<HTMLButtonElement>('button')].find((b) => /cancel|decline|reject/i.test(b.textContent ?? ''))
      expect(decline).toBeDefined()
      act(() => decline!.click())
      await waitFor(() => expect(pending().some((p) => p.id === slide.id)).toBe(false))
    })
  })
}
