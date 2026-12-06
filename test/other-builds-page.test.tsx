import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { TICKET, answerAt } from '../doors.ts'
import type { Proposal } from '../latex/propose.ts'
import { forgetAllProposals } from '../proposals.ts'
import { forgetReview } from '../review.ts'
import { standIn } from '../src/api.ts'
import { App } from '../src/app.tsx'
import { SourceEditor } from '../src/editor/source-editor.tsx'
import type { PreviewProps } from '../src/pdf/pdf-view.tsx'
import { press, row as item } from './menu.ts'

/**
 * #71 in the page: suggestions on the files of another build of the paper — the abstracts a
 * submission's `main_tuni.tex` loads, which `main.tex` does not — are as reviewable in the page as
 * list_proposals says they are pending. The count on the page is the count of what is waiting.
 */

const EPIC = 'thesis'
const MAIN = ['\\documentclass{article}', '\\begin{document}', '\\section{First part}', '\\input{chapters/one}', '\\end{document}', ''].join('\n')
const TUNI = ['\\documentclass{tuni}', '\\abstract{abstract_en}', '\\otherabstract{abstract_fi.tex}', '\\begin{document}', '\\input{chapters/one}', '\\end{document}', ''].join('\n')

let root = ''
let project = ''
const fetchWas = globalThis.fetch

const paper = () => join(project, '.kehikot', 'paper', EPIC)
const write = (file: string, text: string) => {
  const at = join(paper(), file)
  mkdirSync(dirname(at), { recursive: true })
  writeFileSync(at, text)
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kehikko-paper-builds-page-')))
  project = join(root, 'work')
  write('main.tex', MAIN)
  write('main_tuni.tex', TUNI)
  write('chapters/one.tex', 'The first chapter.\n')
  write('abstract_en.tex', 'The abstract in English, weeks behind.\n')
  write('abstract_fi.tex', 'Tiivistelmä suomeksi, viikkoja jäljessä.\n')
  forgetAllProposals()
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

const tool = (name: string, args: Record<string, unknown>): string =>
  (answerAt('POST', '/mcp', new URLSearchParams(), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project, epic: EPIC, ...args } } })!.body as { result: { content: { text: string }[] } }).result.content[0]!.text
const propose = (file: string, find: string, replace: string) => {
  const said = tool('propose_edit', { file, find, replace, why: `Why ${find}` })
  const id = /Filed as (\S+)\./.exec(said)?.[1]
  if (!id) throw new Error(said)
  return id
}
const pending = () => (answerAt('GET', '/api/proposals', new URLSearchParams({ epic: EPIC, project }), null)!.body as unknown as { proposals: Proposal[] }).proposals
const Stub = (_: PreviewProps) => <div data-testid="preview" />
const wait = (ms = 30) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })
const $ = (what: string) => document.querySelector<HTMLElement>(what)
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-change-row]')].map((el) => el.getAttribute('data-change-row'))

describe('suggestions on a file of another build, in the page', () => {
  test('every one list_proposals has is in the list of changes, said to be of another build, and walked to', async () => {
    const en = propose('abstract_en.tex', 'weeks behind', 'up to date')
    const fi = propose('abstract_fi.tex', 'viikkoja jäljessä', 'ajan tasalla')
    const ch = propose('chapters/one.tex', 'The first chapter.', 'The opening chapter.')
    expect(pending().length).toBe(3)

    render(<App editor={SourceEditor} preview={Stub} saveDelay={15} settle={5} />)
    await waitFor(() => expect($('.cm-content')?.textContent).toContain('First part'))
    await wait()

    /* The walk counts all three, as list_proposals and Accept all do. */
    await waitFor(() => expect(item('sg-next')?.textContent ?? '').toContain('3 waiting'))
    expect(item('sg-all')?.textContent).toContain('Accept all 3 suggestions')

    press('pane', 'changes')
    await waitFor(() => expect(rows().sort()).toEqual([ch, en, fi].sort()))
    expect($('[data-changes-count]')!.textContent).toBe('3 changes')
    /* A row of another build's file says so, and which build it is. */
    const enRow = $(`[data-change-row="${en}"]`)!
    expect(enRow.textContent).toContain('abstract_en.tex')
    expect(enRow.textContent).toContain('main_tuni.tex')
    expect($(`[data-change-row="${ch}"]`)!.textContent).not.toContain('main_tuni.tex')

    /* Walked to: the file is opened and the suggestion drawn there. */
    press('pane', 'source')
    await wait()
    for (let i = 0; i < 3; i++) {
      press('sg-next')
      await wait(80)
      if ($('.cm-content')?.textContent?.includes('weeks behind')) break
    }
    await waitFor(() => expect($('.cm-content')?.textContent).toContain('weeks behind'))
    await waitFor(() => expect(document.querySelector(`.cm-content [data-sugg-come="${en}"]`)?.textContent).toBe('up to date'))
  })
})
