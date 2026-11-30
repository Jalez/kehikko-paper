import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'

import { TICKET, answerAt, laterAt } from '../doors.ts'
import type { Proposal } from '../latex/propose.ts'
import { standIn } from '../src/api.ts'
import { App } from '../src/app.tsx'
import { SourceEditor } from '../src/editor/source-editor.tsx'
import type { PreviewProps } from '../src/pdf/pdf-view.tsx'
import { desk, type Desk } from './fake-engine.ts'
import { menu, press, row } from './menu.ts'

/**
 * Two suggestions that quote overlapping text and change words that touch, as a
 * person accepts them: the tag, Accept all and Auto accept. The page, the real editor and the real doors; the rules are in `overlap.test.ts`.
 */
const ONE = ['words about the study', 'things on the plan'] as const
const ED = ['about the study', 'about the studyed'] as const

let at: Desk
let posted: { body: Record<string, unknown>; status: number }[] = []
const fetchWas = globalThis.fetch

beforeEach(() => {
  at = desk()
  posted = []
  ;(window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(`http://127.0.0.1:7870/app?project=${encodeURIComponent(at.project)}&epic=${at.epic}`)
  document.dispatchEvent = (event: Event) => (event.type === 'selectionchange' ? true : EventTarget.prototype.dispatchEvent.call(document, event))
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:7870')
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
    const method = (init?.method ?? 'GET').toUpperCase()
    if (url.pathname === '/api/build') return new Response(JSON.stringify({ ok: true, build: { engine: null, engines: [], how: '', running: false, last: null, pdf: null } }), { headers: { 'content-type': 'application/json' } })
    const reply = (await laterAt(method, url.pathname, url.searchParams, body, TICKET)) ?? answerAt(method, url.pathname, url.searchParams, body, TICKET)
    if (url.pathname === '/api/proposal') posted.push({ body: body!, status: reply!.status })
    return new Response(JSON.stringify(reply?.body ?? { ok: false }), { status: reply?.status ?? 404, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
})
afterEach(async () => {
  cleanup()
  delete (document as { dispatchEvent?: unknown }).dispatchEvent
  globalThis.fetch = fetchWas
  standIn(null)
  await at.close()
})

const q = () => new URLSearchParams({ epic: at.epic, project: at.project })
const tool = (name: string, args: Record<string, unknown>): string =>
  (answerAt('POST', '/mcp', new URLSearchParams(), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project: at.project, epic: at.epic, ...args } } })!.body as { result: { content: { text: string }[] } }).result.content[0]!.text
const propose = (find: string, replace: string, extra: Record<string, unknown> = {}) => {
  const said = tool('propose_edit', { file: 'main.tex', find, replace, why: 'w', ...extra })
  return { id: /Filed as (\S+)\./.exec(said)![1]!, token: /token: (\S+)/.exec(said)![1]! }
}
const list = () => (answerAt('GET', '/api/proposals', q(), null)!.body as unknown as { proposals: Proposal[] }).proposals
const held = () => list().filter((p) => (p.kind ?? 'staged') === 'staged').map((p) => [p.id, p.held])
const Stub = (_: PreviewProps) => <div data-testid="preview" />
const tag = (id: string) => document.querySelector<HTMLElement>(`[data-sugg-tag="${id}"]`)
const ACCEPT = '[data-sugg-answer="accept"]'
const wait = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })
const open = async (...ids: string[]) => {
  render(<App editor={SourceEditor} preview={Stub} saveDelay={15} settle={5} />)
  for (const id of ids) await waitFor(() => expect(tag(id)).not.toBeNull())
}
const text = () => document.body.textContent ?? ''
const statuses = () => posted.map((p) => p.status)

describe('accepted in the page', () => {
  test('the rewrite: the other leaves the text, is listed as out of date, and is never written', async () => {
    const ed = propose(...ED, { agent: 'b' })
    const one = propose(...ONE, { agent: 'a' })
    await open(one.id, ed.id)
    fireEvent.mouseDown(tag(one.id)!.querySelector(ACCEPT)!)
    fireEvent.click(tag(one.id)!.querySelector(ACCEPT)!)
    await waitFor(() => expect(statuses()).toEqual([200]))
    await waitFor(() => expect(tag(ed.id)).toBeNull())
    await wait(60)
    expect(text()).toContain('“about the study” in main.tex (it is not in the file any more)')
    expect(at.disk()).toContain('Some things on the plan, said plainly.')
    expect(held()).toEqual([[ed.id, 'gone']])
    expect(menu().textContent).toContain('1 out of date')
  })

  test('the insertion: the other is marked as changed since, and its Accept writes nothing', async () => {
    const one = propose(...ONE, { agent: 'a' })
    const ed = propose(...ED, { agent: 'b' })
    await open(one.id, ed.id)
    fireEvent.mouseDown(tag(ed.id)!.querySelector(ACCEPT)!)
    fireEvent.click(tag(ed.id)!.querySelector(ACCEPT)!)
    await waitFor(() => expect(statuses()).toEqual([200]))
    await waitFor(() => expect(tag(one.id)?.textContent).toContain('the text changed since this was suggested'))
    const was = at.disk()
    expect(was).toContain('words about the studyed')
    const button = tag(one.id)!.querySelector(ACCEPT)
    fireEvent.mouseDown(button!)
    fireEvent.click(button!)
    await wait(60)
    expect(at.disk()).toBe(was)
    expect(held()).toEqual([[one.id, 'changed']])
  })

  for (const first of ['rewrite', 'insertion'] as const) {
    test(`Accept all, the ${first} first: the other is left and said`, async () => {
      const a = first === 'rewrite' ? propose(...ONE, { agent: 'a' }) : propose(...ED, { agent: 'b' })
      const b = first === 'rewrite' ? propose(...ED, { agent: 'b' }) : propose(...ONE, { agent: 'a' })
      const far = propose('a tpyo', 'a typo', { agent: 'c' })
      await open(a.id, b.id, far.id)
      press('sg-all')
      press('sg-all')
      await waitFor(() => expect(statuses()).toEqual([200, 409, 200]))
      await waitFor(() => expect(text()).toContain('One change was left: not accepted as the file now is.'))
      expect(at.disk()).toContain(first === 'rewrite' ? 'Some things on the plan, said' : 'Some words about the studyed, said')
      expect(at.disk()).toContain('a typo')
      expect(held()).toEqual([[b.id, first === 'rewrite' ? 'gone' : 'changed']])
    })
  }

  test('Auto accept takes the first and leaves the other for the person', async () => {
    const waiting = propose('Another point', 'A second point', { agent: 'w' })
    await open(waiting.id)
    press('auto', true)
    await waitFor(() => expect(row('auto')!.getAttribute('aria-checked')).toBe('true'))
    const one = propose(...ONE, { agent: 'a' })
    const ed = propose(...ED, { agent: 'b' })
    press('sg-next')
    await waitFor(() => expect(document.querySelector('input[data-sugg-why]')).not.toBeNull())
    const why = document.querySelector<HTMLInputElement>('input[data-sugg-why]')!
    act(() => { why.value += '!'; why.dispatchEvent(new Event('input', { bubbles: true })) })
    act(() => { why.dispatchEvent(new Event('blur')) })
    await waitFor(() => expect(at.disk()).toContain('Some things on the plan, said plainly.'))
    await wait(80)
    expect(at.disk()).not.toContain('ed, said')
    expect(held()).toEqual([[waiting.id, undefined], [ed.id, 'gone']])
    void one
  })
})
