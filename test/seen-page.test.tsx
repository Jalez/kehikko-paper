import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TICKET, answerAt } from '../doors.ts'
import { standIn } from '../src/api.ts'
import { App } from '../src/app.tsx'
import { SourceEditor } from '../src/editor/source-editor.tsx'
import type { PreviewProps } from '../src/pdf/pdf-view.tsx'
import { forgetAllProposals } from '../proposals.ts'
import { forgetReview } from '../review.ts'
import { press, row } from './menu.ts'

/**
 * The page and the real doors together: what is on the screen is what is
 * answered, by every way there is of answering (#90). The page hears of nothing
 * by itself here (no watch stream), so a revision is unseen until something asks.
 */
const SOURCE = ['\\documentclass{article}', '\\begin{document}', 'One old thing here.', 'Filler that stays.', 'A paragraph with a tpyo in it.', 'Filler that stays too.', 'And a wrod.', '\\end{document}', ''].join('\n')
const EPIC = 'a-paper'
let root = ''
let project = ''
let main = ''
let posted: { body: Record<string, unknown>; status: number }[] = []
/** Run between a request being asked for and its being answered: what happens on the machine meanwhile. */
let meanwhile: Record<string, () => void> = {}
/** Held back until it is let go: a file's new text on its way to the editor. */
let sourceHeld: Promise<void> | null = null
const fetchWas = globalThis.fetch

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kehikko-paper-seen-page-')))
  project = join(root, 'work')
  mkdirSync(join(project, '.kehikot', 'paper', EPIC), { recursive: true })
  main = join(project, '.kehikot', 'paper', EPIC, 'main.tex')
  writeFileSync(main, SOURCE)
  forgetAllProposals()
  forgetReview(project, EPIC)
  posted = []
  meanwhile = {}
  sourceHeld = null
  ;(window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(`http://127.0.0.1:7870/app?project=${encodeURIComponent(project)}&epic=${EPIC}`)
  document.dispatchEvent = (event: Event) => (event.type === 'selectionchange' ? true : EventTarget.prototype.dispatchEvent.call(document, event))
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:7870')
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
    if (url.pathname === '/api/build') return new Response(JSON.stringify({ ok: true, build: { engine: null, engines: [], how: '', running: false, last: null, pdf: null } }), { headers: { 'content-type': 'application/json' } })
    if (url.pathname === '/api/source' && sourceHeld) await sourceHeld
    meanwhile[url.pathname]?.()
    const reply = answerAt((init?.method ?? 'GET').toUpperCase(), url.pathname, url.searchParams, body, TICKET)
    if (url.pathname === '/api/proposal') posted.push({ body: body!, status: reply!.status })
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

const disk = () => readFileSync(main, 'utf8')
const tool = (name: string, args: Record<string, unknown>): string =>
  (answerAt('POST', '/mcp', new URLSearchParams(), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project, epic: EPIC, ...args } } })!.body as { result: { content: { text: string }[] } }).result.content[0]!.text
const propose = (find: string, replace: string, extra: Record<string, unknown> = {}) => {
  const said = tool('propose_edit', { file: 'main.tex', find, replace, why: 'w', ...extra })
  return { id: /Filed as (\S+)\./.exec(said)![1]!, token: /token: (\S+)/.exec(said)![1]! }
}
const revise = (one: { id: string; token: string }, replace: string) => expect(tool('revise_edit', { ...one, replace, deletes: true })).toStartWith('Revised')
const Stub = (_: PreviewProps) => <div data-testid="preview" />
const tag = (id: string) => document.querySelector<HTMLElement>(`[data-sugg-tag="${id}"]`)
const button = (id: string, what: string) => tag(id)!.querySelector<HTMLElement>(what)!
const ACCEPT = '[data-sugg-answer="accept"]'
const DECLINE = '[data-sugg-answer="reject"]'
const MINE = '[data-sugg-mine]'
const box = (id: string) => document.querySelector<HTMLTextAreaElement>(`[data-sugg-edit="${id}"]`)
const wait = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })
const open = async (...ids: string[]) => {
  render(<App editor={SourceEditor} preview={Stub} saveDelay={15} settle={5} />)
  for (const id of ids) await waitFor(() => expect(tag(id)).not.toBeNull())
}
/** Not taken: nothing written, the new words in place with their buttons, and the person told. */
const shownAgain = async (id: string, words: string) => {
  await waitFor(() => expect(posted.at(-1)?.status).toBe(409))
  expect(disk()).toBe(SOURCE)
  await waitFor(() => expect(document.querySelector(`[data-sugg-come="${id}"]`)?.textContent).toBe(words))
  expect(button(id, ACCEPT).closest('[hidden]')).toBeNull()
  expect(button(id, DECLINE).closest('[hidden]')).toBeNull()
  await waitFor(() => expect(document.body.textContent).toContain('look at it again'))
}

describe('every way of accepting takes only what is on the screen', () => {
  const ways: [string, (id: string) => Promise<void>][] = [
    ['Accept on the tag', async (id) => act(() => button(id, ACCEPT).click())],
    ['the header’s Accept', async () => { press('sg-next'); await wait(40); press('sg-accept') }],
    ['the key', async () => { press('sg-next'); await wait(40); act(() => { fireEvent.keyDown(window, { code: 'Enter', altKey: true }) }) }],
    ['Decline on the tag', async (id) => { act(() => button(id, DECLINE).click()); act(() => button(id, DECLINE).click()) }],
  ]
  for (const [name, answerIt] of ways) {
    test(`${name}: a version revised unseen is shown instead, and then can be answered`, async () => {
      const one = propose('old', 'new')
      await open(one.id)
      /* In the moment before the answer arrives: nothing the page hears before its press. */
      meanwhile['/api/proposal'] = () => { delete meanwhile['/api/proposal']; revise(one, 'UNSEEN') }
      await answerIt(one.id)
      await shownAgain(one.id, 'UNSEEN')
      /* A press in the same breath is still about the words before. */
      act(() => button(one.id, ACCEPT).click())
      await wait(30)
      expect(posted).toHaveLength(1)
      expect(disk()).toBe(SOURCE)
      await wait(850)
      act(() => button(one.id, ACCEPT).click())
      await waitFor(() => expect(disk()).toContain('One UNSEEN thing'))
    })
  }

  test('what arrives while the editor’s text is being saved is not seen either', async () => {
    const one = propose('old', 'new')
    await open(one.id)
    act(() => { typeIn('Filler that stays.', 'Filler that stayed.') })
    meanwhile['/api/file'] = () => { delete meanwhile['/api/file']; revise(one, 'UNSEEN') }
    act(() => button(one.id, ACCEPT).click())
    await waitFor(() => expect(posted.at(-1)?.status).toBe(409))
    expect(disk()).toBe(SOURCE.replace('stays.', 'stayed.'))
  })

  test('Accept all takes the ones that read as they did and leaves the one that does not', async () => {
    const a = propose('old', 'new')
    const b = propose('tpyo', 'typo')
    await open(a.id, b.id)
    meanwhile['/api/proposal'] = () => { delete meanwhile['/api/proposal']; revise(b, 'UNSEEN') }
    press('sg-all')
    press('sg-all')
    await waitFor(() => expect(posted).toHaveLength(2))
    expect(posted.map((p) => p.status)).toEqual([200, 409])
    expect(disk()).toBe(SOURCE.replace('old', 'new'))
    await waitFor(() => expect(document.body.textContent).toContain('One change was left'))
    expect(tag(b.id)).not.toBeNull()
  })

  test('the author’s own words are kept when the suggestion changed under them, and the new suggestion is shown beside them', async () => {
    const one = propose('old', 'new')
    await open(one.id)
    act(() => tag(one.id)!.querySelector<HTMLElement>('[data-sugg-open]')!.click())
    await waitFor(() => expect(box(one.id)).not.toBeNull())
    act(() => { box(one.id)!.value = 'mine'; box(one.id)!.dispatchEvent(new Event('input', { bubbles: true })) })
    meanwhile['/api/proposal'] = () => { delete meanwhile['/api/proposal']; revise(one, 'UNSEEN') }
    act(() => button(one.id, MINE).click())
    await waitFor(() => expect(posted.at(-1)?.status).toBe(409))
    expect(disk()).toBe(SOURCE)
    await waitFor(() => expect(document.querySelector('[data-sugg-newer]')?.textContent).toContain('UNSEEN'))
    expect(box(one.id)!.value).toBe('mine')
    expect(button(one.id, MINE).hidden).toBe(false)
    /* Typed on, and drawn again: still said. */
    act(() => { box(one.id)!.value = 'mine'; box(one.id)!.dispatchEvent(new Event('input', { bubbles: true })) })
    for (const shown of [false, true]) {
      act(() => tag(one.id)!.querySelector<HTMLElement>('[data-sugg-open]')!.click())
      await waitFor(() => expect(box(one.id) !== null).toBe(shown))
    }
    expect(document.querySelector('[data-sugg-newer]')?.textContent).toContain('UNSEEN')
    await wait(850)
    act(() => button(one.id, MINE).click())
    await waitFor(() => expect(disk()).toContain('One mine thing'))
  })

  test('words typed in a box that was closed are there to see again when the suggestion turns out to be another', async () => {
    const one = propose('old', 'new')
    await open(one.id)
    const toggle = () => act(() => tag(one.id)!.querySelector<HTMLElement>('[data-sugg-open]')!.click())
    toggle()
    await waitFor(() => expect(box(one.id)).not.toBeNull())
    act(() => { box(one.id)!.value = 'mine'; box(one.id)!.dispatchEvent(new Event('input', { bubbles: true })) })
    toggle()
    await waitFor(() => expect(box(one.id)).toBeNull())
    meanwhile['/api/proposal'] = () => { delete meanwhile['/api/proposal']; revise(one, 'UNSEEN') }
    act(() => button(one.id, ACCEPT).click())
    await waitFor(() => expect(posted.at(-1)?.status).toBe(409))
    await waitFor(() => expect(box(one.id)?.value).toBe('mine'))
    expect(document.querySelector('[data-sugg-newer]')?.textContent).toContain('UNSEEN')
    expect(disk()).toBe(SOURCE)
  })

  test('an answer refused for another reason keeps what the author typed', async () => {
    const one = propose('old thing', 'new thing')
    await open(one.id)
    act(() => tag(one.id)!.querySelector<HTMLElement>('[data-sugg-open]')!.click())
    await waitFor(() => expect(box(one.id)).not.toBeNull())
    act(() => { box(one.id)!.value = 'mine'; box(one.id)!.dispatchEvent(new Event('input', { bubbles: true })) })
    /* The quoted words are there twice: which is meant is not said, so nothing is written. */
    meanwhile['/api/proposal'] = () => { delete meanwhile['/api/proposal']; writeFileSync(main, SOURCE.replace('old thing', 'old thing and old thing')) }
    act(() => button(one.id, MINE).click())
    await waitFor(() => expect(posted.at(-1)?.status).toBe(409))
    await wait(40)
    /* Put back: the suggestion is drawn again, with the typed words still in its box. */
    writeFileSync(main, SOURCE)
    press('jump', false)
    await waitFor(() => expect(box(one.id)?.value).toBe('mine'))
    expect(button(one.id, MINE).hidden).toBe(false)
    expect(disk()).toBe(SOURCE)
  })
})

describe('the moment after', () => {
  const ask = (id: string) => {
    const why = tag(id)!.querySelector<HTMLInputElement>('input[data-sugg-why]')!
    act(() => { why.value += '!'; why.dispatchEvent(new Event('input', { bubbles: true })) })
    act(() => { why.dispatchEvent(new Event('blur')) })
  }

  test('held back as out of date meanwhile: refused, and the typed words are still there', async () => {
    const one = propose('old thing', 'new thing')
    await open(one.id)
    act(() => tag(one.id)!.querySelector<HTMLElement>('[data-sugg-open]')!.click())
    await waitFor(() => expect(box(one.id)).not.toBeNull())
    act(() => { box(one.id)!.value = 'mine'; box(one.id)!.dispatchEvent(new Event('input', { bubbles: true })) })
    meanwhile['/api/proposal'] = () => {
      delete meanwhile['/api/proposal']
      writeFileSync(main, SOURCE.replace('old thing', 'old thing and old thing'))
      answerAt('GET', '/api/proposals', new URLSearchParams({ epic: EPIC, project }), null)
    }
    act(() => button(one.id, MINE).click())
    await waitFor(() => expect(posted.at(-1)?.status).toBe(409))
    await wait(40)
    writeFileSync(main, SOURCE)
    press('jump', false)
    await waitFor(() => expect(box(one.id)?.value).toBe('mine'))
  })

  test('Accept all pressed as the words change takes none of them', async () => {
    const a = propose('old', 'new')
    const b = propose('tpyo', 'typo')
    await open(a.id, b.id)
    press('sg-next')
    await waitFor(() => expect(tag(a.id)!.querySelector('input[data-sugg-why]')).not.toBeNull())
    revise(b, 'UNSEEN')
    ask(a.id)
    await waitFor(() => expect(tag(b.id)!.textContent).toContain('revised'))
    press('sg-all')
    press('sg-all')
    await wait(40)
    expect(posted).toHaveLength(0)
    expect(disk()).toBe(SOURCE)
  })

  test('a suggestion whose new words came with the answer to the author’s own save is just as new', async () => {
    const one = propose('old', 'new')
    await open(one.id)
    meanwhile['/api/file'] = () => { delete meanwhile['/api/file']; revise(one, 'UNSEEN') }
    act(() => { typeIn('Filler that stays.', 'Filler that stayed.') })
    await waitFor(() => expect(tag(one.id)!.textContent).toContain('revised'))
    act(() => button(one.id, ACCEPT).click())
    await wait(40)
    expect(posted).toHaveLength(0)
    expect(disk()).toContain('One old thing')
  })
})

/** Type in the source: through the editor's own text, as a keystroke does. */
function typeIn(was: string, now: string) {
  const content = document.querySelector('.cm-content') as unknown as { cmTile?: { view?: EditorLike }; cmView?: { view?: EditorLike; rootView?: { view: EditorLike } } }
  const view = content.cmTile?.view ?? content.cmView?.view ?? content.cmView?.rootView?.view
  const at = view!.state.doc.toString().indexOf(was)
  view!.dispatch({ changes: { from: at, to: at + was.length, insert: now }, userEvent: 'input.type' })
}
interface EditorLike { state: { doc: { toString(): string } }; dispatch(tr: unknown): void }

describe('a change in the file', () => {
  const diskId = () => ((answerAt('GET', '/api/proposals', new URLSearchParams({ epic: EPIC, project }), null)!.body as { proposals: { id: string }[] }).proposals[0]!.id)
  const changed = () => {
    diskList()
    writeFileSync(main, SOURCE.replace('a tpyo', 'a typo'))
    return diskId()
  }
  const diskList = () => answerAt('GET', '/api/proposals', new URLSearchParams({ epic: EPIC, project }), null)

  test('written over unseen is not accepted', async () => {
    const id = changed()
    await open(id)
    meanwhile['/api/proposal'] = () => { delete meanwhile['/api/proposal']; writeFileSync(main, SOURCE.replace('a tpyo', 'a UNSEEN')) }
    act(() => button(id, ACCEPT).click())
    await waitFor(() => expect(posted.at(-1)?.status).toBe(409))
    expect((diskList()!.body as { proposals: unknown[] }).proposals).toHaveLength(1)
  })

  test('written over, and the list here before the editor has the text: what is not on the screen is not accepted', async () => {
    const id = changed()
    await open(id)
    press('sg-next')
    await waitFor(() => expect(tag(id)!.querySelector('input[data-sugg-why]')).not.toBeNull())
    let letGo = () => {}
    sourceHeld = new Promise((done) => (letGo = done))
    writeFileSync(main, SOURCE.replace('a tpyo', 'a UNSEEN'))
    const why = tag(id)!.querySelector<HTMLInputElement>('input[data-sugg-why]')!
    act(() => { why.value += '!'; why.dispatchEvent(new Event('input', { bubbles: true })) })
    act(() => { why.dispatchEvent(new Event('blur')) })
    /* Not drawable over the text that is there: the tag goes. */
    await waitFor(() => expect(tag(id) === null).toBe(true))
    await wait(900)
    expect(document.querySelector('.cm-content')!.textContent).toContain('a typo')
    press('sg-accept')
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]!.status).toBe(409)
    expect((diskList()!.body as { proposals: unknown[] }).proposals).toHaveLength(1)
    letGo()
    /* The new words where they stand, after the ones that were there. */
    await waitFor(() => expect(document.querySelector(`ins[data-sugg-come="${id}"]`)?.textContent).toBe('UNSEEN'))
    expect(document.querySelector(`del[data-sugg-gone="${id}"]`)?.textContent).toBe('tpyo')
  })

  test('the author’s own typing in it, saved, can be accepted on its tag at once', async () => {
    const id = changed()
    await open(id)
    act(() => { typeIn('a typo', 'a misprint') })
    await waitFor(() => expect(disk()).toContain('a misprint'))
    await waitFor(() => expect(tag(id)).not.toBeNull())
    act(() => button(id, ACCEPT).click())
    await waitFor(() => expect(posted.at(-1)?.status).toBe(200))
  })

  test('the author’s own typing in it is what they see: accepted in one press', async () => {
    const id = changed()
    await open(id)
    press('sg-next')
    await wait(40)
    act(() => { typeIn('a typo', 'a misprint') })
    press('sg-accept')
    await waitFor(() => expect(posted.at(-1)?.status).toBe(200))
    expect(disk()).toBe(SOURCE.replace('a tpyo', 'a misprint'))
    expect((diskList()!.body as { proposals: unknown[] }).proposals).toHaveLength(0)
  })
})

describe('Auto accept', () => {
  const ask = () => {
    /* Anything the server answers brings the list: here, the answer to a reason written on a tag. */
    const why = document.querySelector<HTMLInputElement>('input[data-sugg-why]')!
    act(() => { why.value += '!'; why.dispatchEvent(new Event('input', { bubbles: true })) })
    act(() => { why.dispatchEvent(new Event('blur')) })
  }
  const turnOn = async () => {
    press('auto', true)
    await waitFor(() => expect(row('auto')!.getAttribute('aria-checked')).toBe('true'))
    press('sg-next')
    await waitFor(() => expect(document.querySelector('input[data-sugg-why]')).not.toBeNull())
    await wait(30)
  }

  test('takes what arrives, as it arrived', async () => {
    const waitingOne = propose('old', 'new')
    await open(waitingOne.id)
    await turnOn()
    propose('tpyo', 'typo')
    ask()
    await waitFor(() => expect(disk()).toContain('a typo in it'))
    /* What was already waiting is left for the person. */
    expect(disk()).toContain('One old thing')
  })

  test('one revised before it could be taken is left for the person', async () => {
    const waitingOne = propose('old', 'new')
    await open(waitingOne.id)
    await turnOn()
    const one = propose('tpyo', 'typo')
    meanwhile['/api/proposal'] = () => { delete meanwhile['/api/proposal']; revise(one, 'UNSEEN') }
    ask()
    await waitFor(() => expect(posted.at(-1)?.status).toBe(409))
    await wait(60)
    expect(posted).toHaveLength(1)
    expect(disk()).toBe(SOURCE)
    expect(tag(one.id)).not.toBeNull()
  })

  test('the second of two, revised while the first was being taken, is left', async () => {
    const waitingOne = propose('old', 'new')
    await open(waitingOne.id)
    await turnOn()
    propose('tpyo', 'typo')
    const second = propose('wrod', 'word')
    meanwhile['/api/proposal'] = () => { delete meanwhile['/api/proposal']; revise(second, 'UNSEEN') }
    ask()
    await waitFor(() => expect(posted.map((p) => p.status)).toEqual([200, 409]))
    expect(disk()).toBe(SOURCE.replace('tpyo', 'typo'))
  })

  test('a newcomer to a group that was waiting does not take the group with it', async () => {
    const waitingOne = propose('old', 'new', { group: 'g' })
    await open(waitingOne.id)
    await turnOn()
    const joined = propose('tpyo', 'typo', { group: 'g' })
    ask()
    await waitFor(() => expect(tag(joined.id)).not.toBeNull())
    await wait(60)
    expect(posted).toHaveLength(0)
    expect(disk()).toBe(SOURCE)
  })
})
