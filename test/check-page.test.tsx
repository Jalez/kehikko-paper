import { journey } from '../behaviour/journey.ts'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'

import { LIMITS } from 'kehikot-module-protocol'

import { compile } from '../compile/build.ts'
import { checking, checksOn } from '../compile/check.ts'
import { TICKET, answerAt, laterAt } from '../doors.ts'
import type { Check, Proposal } from '../latex/propose.ts'
import { standIn } from '../src/api.ts'
import { App } from '../src/app.tsx'
import { headerOf } from '../src/header.ts'
import { SourceEditor } from '../src/editor/source-editor.tsx'
import type { PreviewProps } from '../src/pdf/pdf-view.tsx'
import { desk, until, type Desk } from './fake-engine.ts'
import { press, row } from './menu.ts'

/**
 * What the person sees of it (#90): beside every Accept whether the paper
 * compiles with that change, one more press where it would stop compiling, by
 * every way there is of accepting, and the way back when it did stop. The page,
 * the real doors and the real queue; the engine is `fake-engine.ts`.
 */
const HEADING = '\\section{Design of the study}'
const CUT = '\\section{Design of the'
const ITEMS = '\\item One point that is made here.\n\\item Another point, with a tpyo in it.'
const NO_ITEMS = 'One point that is made here.\nAnother point, with a tpyo in it.'

let at: Desk
let posted: { body: Record<string, unknown>; status: number }[] = []
/** Whether the page is told where its build stands: the real engine's, or none. */
let builds = false
let meanwhile: Record<string, () => void> = {}
const fetchWas = globalThis.fetch

beforeEach(() => {
  at = desk()
  posted = []
  builds = false
  meanwhile = {}
  ;(window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(`http://127.0.0.1:7870/app?project=${encodeURIComponent(at.project)}&epic=${at.epic}`)
  document.dispatchEvent = (event: Event) => (event.type === 'selectionchange' ? true : EventTarget.prototype.dispatchEvent.call(document, event))
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:7870')
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
    const method = (init?.method ?? 'GET').toUpperCase()
    if (url.pathname === '/api/build' && !builds) return new Response(JSON.stringify({ ok: true, build: { engine: null, engines: [], how: '', running: false, last: null, pdf: null } }), { headers: { 'content-type': 'application/json' } })
    meanwhile[url.pathname]?.()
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
const list = () => answerAt('GET', '/api/proposals', q(), null)!.body as unknown as { proposals: Proposal[]; together: Check | null }
const checkOf = (id: string) => list().proposals.find((p) => p.id === id)?.check
const settled = (...ids: string[]) => until(() => ids.every((id) => ['ok', 'breaks', 'already', 'none', 'fixes'].includes(checkOf(id)?.state ?? '')))
const Stub = (_: PreviewProps) => <div data-testid="preview" />
const tag = (id: string) => document.querySelector<HTMLElement>(`[data-sugg-tag="${id}"]`)
const button = (id: string, what: string) => tag(id)!.querySelector<HTMLElement>(what)!
const ACCEPT = '[data-sugg-answer="accept"]'
const DECLINE = '[data-sugg-answer="reject"]'
const word = (id: string) => button(id, '[data-sugg-answer="accept"] [data-sugg-word]').textContent
const said = (id: string) => button(id, '[data-sugg-compiles]')
const wait = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })
const on = () => checksOn({ settle: 5 })
/** Something the server answers: how the page hears here, having no watch stream. */
const hear = async () => {
  const was = row('jump')!.getAttribute('aria-checked') === 'true'
  press('jump', !was)
  await wait(30)
}
const open = async (...ids: string[]) => {
  render(<App editor={SourceEditor} preview={Stub} saveDelay={15} settle={5} />)
  for (const id of ids) await waitFor(() => expect(tag(id)).not.toBeNull())
}
const box = (id: string) => document.querySelector<HTMLTextAreaElement>(`[data-sugg-edit="${id}"]`)

describe('beside the buttons', () => {
  journey('UC-PAPER-14',
    ["Given some suggestions compile and one breaks a heading", async () => {
      on()
      const bad = propose(HEADING, CUT)
      const fine = propose('said plainly', 'said clearly')
      const a = propose('One point', 'One thing', { group: 'g' })
      const b = propose('a tpyo', 'a typo', { group: 'g' })
      await settled(bad.id, fine.id, a.id)
      return { bad, fine, a, b }
    }],
    ["When I open their review tags", async ({ bad, fine, a, b }) => {
      await open(bad.id, fine.id, a.id, b.id)
      return { bad, fine, a, b }
    }],
    ["Then the broken change names its first error and the others say they compile", async ({ bad, fine, a, b }) => {
      expect(said(bad.id).hidden).toBe(false)
      expect(said(bad.id).textContent).toBe('The paper compiles now and would not with this change. First error: main.tex, line 3: Paragraph ended before \\@ssect was complete.')
      expect(word(bad.id)).toBe('Accept change (would not compile)')
      expect(button(bad.id, ACCEPT).getAttribute('aria-label')).toStartWith('Accept change (would not compile)')
      for (const id of [fine.id, a.id, b.id]) {
        expect(said(id).textContent).toBe('Compiles.')
        expect(word(id)).toBe('Accept change')
      }
    }],
  )

  test('what is not known yet says so, and is said when it is; a reason being written is not taken away by it', async () => {
    const one = propose(HEADING, CUT)
    await open(one.id)
    expect(said(one.id).hidden).toBe(true)
    press('sg-next')
    await waitFor(() => expect(tag(one.id)!.querySelector('input[data-sugg-why]')).not.toBeNull())
    at.hold()
    on()
    await hear()
    await waitFor(() => expect(said(one.id).textContent).toMatch(/^(Not checked yet|Checking) whether it compiles/))
    const field = tag(one.id)!.querySelector<HTMLInputElement>('input[data-sugg-why]')!
    act(() => { field.focus(); field.value = 'half a rea' })
    at.letGo()
    await settled(one.id)
    const drawn = tag(one.id)
    await hear()
    await waitFor(() => expect(word(one.id)).toContain('would not compile'))
    expect(tag(one.id)).toBe(drawn)
    expect(tag(one.id)!.querySelector<HTMLInputElement>('input[data-sugg-why]')).toBe(field)
    expect(field.value).toBe('half a rea')
  })

  test('nor is the field for why it is declined, on a tag nobody is on', async () => {
    const one = propose(HEADING, CUT)
    await open(one.id)
    act(() => button(one.id, DECLINE).click())
    const drawn = tag(one.id)
    on()
    await hear()
    await settled(one.id)
    await hear()
    await waitFor(() => expect(word(one.id)).toContain('would not compile'))
    expect(tag(one.id)).toBe(drawn)
  })

  test('the engine’s and the paper’s words are text, never markup', async () => {
    on()
    const one = propose('said plainly', '\\includegraphics{<img/onerror=x>}')
    await settled(one.id)
    await open(one.id)
    expect(said(one.id).textContent).toContain('<img/onerror=x>')
    expect(tag(one.id)!.querySelector('img')).toBeNull()
  })
})

describe('accepting one it would not compile with', () => {
  const ways: [string, (id: string) => Promise<void>][] = [
    ['on the tag', async (id) => act(() => button(id, ACCEPT).click())],
    ['from the header', async () => { press('sg-next'); await wait(40); press('sg-accept') }],
    ['by the key', async () => { press('sg-next'); await wait(40); act(() => { fireEvent.keyDown(window, { code: 'Enter', altKey: true }) }) }],
  ]
  const again: Record<string, (id: string) => void> = {
    'on the tag': (id) => act(() => button(id, ACCEPT).click()),
    'from the header': () => press('sg-accept'),
    'by the key': () => act(() => { fireEvent.keyDown(window, { code: 'Enter', altKey: true }) }),
  }
  for (const [name, first] of ways) {
    test(`${name}: the first press says so and accepts nothing; Accept anyway, pressed after it was there to read, does`, async () => {
      on()
      const one = propose(HEADING, CUT)
      const other = propose('a tpyo', 'a typo')
      await settled(one.id, other.id)
      await open(one.id, other.id)
      const was = at.disk()
      await first(one.id)
      await waitFor(() => expect(word(one.id)).toBe('Accept anyway'))
      expect(said(one.id).textContent).toStartWith('Not accepted yet.')
      expect(document.body.textContent).toContain('Press Accept anyway to accept it.')
      expect(row('sg-accept')!.textContent).toContain('Accept anyway')
      expect(button(one.id, DECLINE).closest('[hidden]')).toBeNull()
      /* The other is not half accepted with it. */
      expect(word(other.id)).toBe('Accept change')
      /* A double click, a held key: the same press. And each puts off when the next one counts. */
      for (let i = 0; i < 6; i++) {
        again[name]!(one.id)
        await wait(250)
      }
      expect(posted).toHaveLength(0)
      expect(at.disk()).toBe(was)
      await wait(850)
      again[name]!(one.id)
      await waitFor(() => expect(posted).toHaveLength(1))
      expect(posted[0]!.body.anyway).toBe(true)
      await waitFor(() => expect(at.disk()).toContain(`${CUT}\n`))
    }, 10000)
  }

  test('a keyboard on the button stays on it, for the second press', async () => {
    on()
    const one = propose(HEADING, CUT)
    await settled(one.id)
    await open(one.id)
    button(one.id, ACCEPT).focus()
    act(() => button(one.id, ACCEPT).click())
    await waitFor(() => expect(word(one.id)).toBe('Accept anyway'))
    await waitFor(() => expect(document.activeElement === button(one.id, ACCEPT)).toBe(true))
  })

  test('declining is as it was', async () => {
    on()
    const one = propose(HEADING, CUT)
    await settled(one.id)
    await open(one.id)
    act(() => button(one.id, ACCEPT).click())
    act(() => button(one.id, DECLINE).click())
    act(() => button(one.id, DECLINE).click())
    await waitFor(() => expect(posted.at(-1)).toMatchObject({ status: 200, body: { decision: 'reject' } }))
    expect(at.disk()).toContain(HEADING)
  })

  test('gone to another and back, the first press is the first again', async () => {
    on()
    const one = propose(HEADING, CUT)
    const two = propose('a tpyo', 'a typo')
    await settled(one.id, two.id)
    await open(one.id, two.id)
    act(() => button(one.id, ACCEPT).click())
    await waitFor(() => expect(word(one.id)).toBe('Accept anyway'))
    press('sg-next')
    press('sg-next')
    await waitFor(() => expect(word(one.id)).toBe('Accept change (would not compile)'))
    await wait(850)
    act(() => button(one.id, ACCEPT).click())
    await wait(50)
    expect(posted).toHaveLength(0)
  })

  test('revised in between, the first press is the first again', async () => {
    on()
    const one = propose(HEADING, CUT)
    await settled(one.id)
    await open(one.id)
    act(() => button(one.id, ACCEPT).click())
    await waitFor(() => expect(word(one.id)).toBe('Accept anyway'))
    tool('revise_edit', { ...one, replace: '\\section{Another {cut', deletes: true })
    await settled(one.id)
    await hear()
    await waitFor(() => expect(tag(one.id)!.textContent).toContain('revised'))
    await wait(850)
    act(() => button(one.id, ACCEPT).click())
    await wait(50)
    expect(posted).toHaveLength(0)
    expect(at.disk()).toContain(HEADING)
  })

  test('found out between the drawing and the press: refused, said, and the next press accepts it anyway', async () => {
    const one = propose(HEADING, CUT)
    await open(one.id)
    on()
    await settled(one.id)
    act(() => button(one.id, ACCEPT).click())
    await waitFor(() => expect(posted.at(-1)?.status).toBe(409))
    await waitFor(() => expect(word(one.id)).toBe('Accept anyway'))
    expect(at.disk()).toContain(HEADING)
    await wait(850)
    act(() => button(one.id, ACCEPT).click())
    await waitFor(() => expect(at.disk()).toContain(`${CUT}\n`))
  })

  test('the author’s own words in its place are not held up by what the suggestion does', async () => {
    on()
    const one = propose(HEADING, CUT)
    await settled(one.id)
    await open(one.id)
    act(() => tag(one.id)!.querySelector<HTMLElement>('[data-sugg-open]')!.click())
    await waitFor(() => expect(box(one.id)).not.toBeNull())
    act(() => { box(one.id)!.value = '\\section{Mine}'; box(one.id)!.dispatchEvent(new Event('input', { bubbles: true })) })
    expect(word(one.id)).toBe('Accept as suggested (would not compile)')
    act(() => button(one.id, '[data-sugg-mine]').click())
    await waitFor(() => expect(at.disk()).toContain('\\section{Mine}'))
    expect(posted).toHaveLength(1)
  })
})

describe('Accept all', () => {
  test('what the header says of it is short enough for a header, however many wait', () => {
    const state = { tab: 'source', proposals: 0, tabs: [], file: 'main.tex', listed: [], jumps: [], auto: false, log: null, chapter: null, eachOffered: false, chaptersBusy: false, engine: 'tectonic', compiling: false, ran: null, pages: null, pdf: false, commit: null } as const
    for (const allBreaks of ['all', 'one', null] as const) {
      for (const anyway of [true, false]) {
        const items = headerOf({ ...state, suggest: { stops: 999, position: '1 of 999', editing: false, busy: false, breaks: true, anyway, allBreaks } })
        for (const item of items) if ('label' in item) expect(item.label.length).toBeLessThanOrEqual(LIMITS.HEADER_LABEL)
        expect(items.find((one) => one.id === 'sg-all')!.label.includes('would not compile')).toBe(allBreaks !== null)
        expect(items.find((one) => one.id === 'sg-accept')!.label).toContain('would not compile')
      }
    }
  })

  test('says before it is pressed that the paper would not compile with all of them, and its confirmed press takes them', async () => {
    on()
    const bad = propose(ITEMS, NO_ITEMS)
    const fine = propose('said plainly', 'said clearly')
    await settled(bad.id, fine.id)
    await until(() => list().together?.state === 'breaks')
    await open(bad.id, fine.id)
    expect(row('sg-all')!.textContent).toContain('Accept all 2 anyway · would not compile')
    await wait(850)
    press('sg-all')
    expect(posted).toHaveLength(0)
    press('sg-all')
    await waitFor(() => expect(posted.map((p) => p.status)).toEqual([200, 200]))
    expect(new Set(posted.map((p) => p.body.batch)).size).toBe(1)
    expect(typeof posted[0]!.body.batch).toBe('string')
    expect(at.disk()).toContain('said clearly')
  })

  test('found out just now: a press that follows at once is not the one that accepts them anyway', async () => {
    const bad = propose(ITEMS, NO_ITEMS)
    const fine = propose('said plainly', 'said clearly')
    await open(bad.id, fine.id)
    on()
    await settled(bad.id, fine.id)
    await until(() => list().together?.state === 'breaks')
    await hear()
    press('sg-all')
    press('sg-all')
    await wait(50)
    expect(posted).toHaveLength(0)
  })

  test('that compile together, and neither alone, are taken', async () => {
    on()
    const a = propose('\\begin{itemize}', '\\begin{itemize}{')
    const b = propose('\\end{itemize}', '}\\end{itemize}')
    await settled(a.id, b.id)
    await until(() => list().together?.state === 'ok')
    expect(checkOf(a.id)!.state).toBe('breaks')
    await open(a.id, b.id)
    expect(row('sg-all')!.textContent).not.toContain('would not')
    press('sg-all')
    press('sg-all')
    await waitFor(() => expect(posted.map((p) => p.status)).toEqual([200, 200]))
  })

  test('not yet known of all of them, and known of one: it says one, and where that was never said it is left', async () => {
    const bad = propose(HEADING, CUT)
    const fine = propose('said plainly', 'said clearly')
    await open(bad.id, fine.id)
    on()
    await settled(bad.id, fine.id)
    /* The page has heard of none of it. */
    press('sg-all')
    press('sg-all')
    await waitFor(() => expect(posted).toHaveLength(2))
    expect(posted.map((p) => p.status).sort()).toEqual([200, 409])
    expect(at.disk()).toContain(HEADING)
    await waitFor(() => expect(document.body.textContent).toContain('One change was left: the paper would not compile with it'))
  })
})

describe('Auto accept', () => {
  const turnOn = async () => {
    press('auto', true)
    await waitFor(() => expect(row('auto')!.getAttribute('aria-checked')).toBe('true'))
    press('sg-next')
    await waitFor(() => expect(document.querySelector('input[data-sugg-why]')).not.toBeNull())
    await wait(30)
  }
  /* Jump is idle under Auto accept: the answer to a reason written on the tag of the one left for the person. */
  const hear = async () => {
    const why = document.querySelector<HTMLInputElement>('input[data-sugg-why]')!
    act(() => { why.value += '!'; why.dispatchEvent(new Event('input', { bubbles: true })) })
    act(() => { why.dispatchEvent(new Event('blur')) })
    await wait(60)
  }

  test('waits until it is known, takes what compiles, and leaves one that would stop the paper compiling to the person', async () => {
    on()
    const waiting = propose('Some words', 'Several words')
    await settled(waiting.id)
    await open(waiting.id)
    await turnOn()
    at.hold()
    const bad = propose(HEADING, CUT)
    const fine = propose('a tpyo', 'a typo')
    await until(() => checking())
    await hear()
    /* The page has heard of both, and of neither whether the paper compiles with it. */
    await waitFor(() => expect([said(bad.id).textContent, said(fine.id).textContent].join(' ')).toMatch(/^Checking whether .*Not checked yet whether/))
    await wait(30)
    expect(posted).toHaveLength(0)
    at.letGo()
    await settled(bad.id, fine.id)
    await hear()
    await waitFor(() => expect(at.disk()).toContain('a typo'))
    await settled(bad.id)
    await hear()
    await hear()
    expect(at.disk()).toContain(HEADING)
    expect(posted.map((p) => p.status)).toEqual([200])
    expect(tag(bad.id)).not.toBeNull()
  }, 15000)

  test('takes them one at a time: what was found out about the second was with the text before the first', async () => {
    on()
    const waiting = propose('Some words', 'Several words')
    await settled(waiting.id)
    await open(waiting.id)
    await turnOn()
    /* Each compiles alone; the second does not once the first is in. */
    const a = propose('\\item One', '\\textbullet One')
    const b = propose('\\item Another', '\\textbullet Another')
    await settled(a.id, b.id)
    await hear()
    await waitFor(() => expect(at.disk()).toContain('\\textbullet One'))
    await settled(b.id)
    await hear()
    await hear()
    expect(checkOf(b.id)!.state).toBe('breaks')
    expect(at.disk()).toContain('\\item Another')
  }, 15000)

  test('revised while it was being found out: left for the person', async () => {
    on()
    const waiting = propose('Some words', 'Several words')
    await settled(waiting.id)
    await open(waiting.id)
    await turnOn()
    const one = propose('a tpyo', 'a SLOW typo')
    await hear()
    tool('revise_edit', { ...one, replace: 'a misprint', deletes: true })
    await settled(one.id)
    await hear()
    await hear()
    expect(posted).toHaveLength(0)
    expect(tag(one.id)).not.toBeNull()
  })
})

describe('the way back', () => {
  const broken = async () => {
    builds = true
    await compile(at.epic, at.project)
    const one = propose(HEADING, CUT)
    const was = at.disk()
    await open(one.id)
    /* Accepted while nothing was known of it: the compile that follows is what says so. */
    act(() => button(one.id, ACCEPT).click())
    await waitFor(() => expect(document.querySelector('[data-broke]')).not.toBeNull(), { timeout: 4000 })
    return was
  }

  test('a compile that fails after an accept offers Cancel right there, and it puts the file back as it was', async () => {
    const was = await broken()
    expect(at.disk()).not.toBe(was)
    const strip = document.querySelector<HTMLElement>('[data-broke]')!
    expect(strip.getAttribute('role')).toBe('alert')
    expect(strip.textContent).toContain('The paper compiled before the last accepted change, and does not now. First error: main.tex, line 3: Paragraph ended before \\@ssect was complete.')
    const undo = strip.querySelector<HTMLElement>('[data-broke-undo]')!
    expect(undo.textContent).toBe('Cancel the last accepted change')
    act(() => undo.click())
    await waitFor(() => expect(at.disk()).toBe(was))
    await waitFor(() => expect(document.querySelector('[data-broke]')).toBeNull())
    await waitFor(() => expect(document.querySelector('.cm-content')!.textContent).toContain(HEADING))
  }, 10000)

  test('typed in since: the typing is saved, nothing is put back, and the person is told', async () => {
    await broken()
    act(() => { typeIn('said plainly', 'said MINE') })
    act(() => document.querySelector<HTMLElement>('[data-broke-undo]')!.click())
    await waitFor(() => expect(document.body.textContent).toContain('main.tex has changed since that was accepted'))
    expect(at.disk()).toContain('said MINE')
    expect(at.disk()).not.toContain(HEADING)
  }, 10000)

  test('Keep it puts it away', async () => {
    await broken()
    act(() => document.querySelector<HTMLElement>('[data-broke-keep]')!.click())
    await wait(20)
    expect(document.querySelector('[data-broke]')).toBeNull()
    await hear()
    expect(document.querySelector('[data-broke]')).toBeNull()
    expect(at.disk()).not.toContain(HEADING)
  }, 10000)
})

/** Type in the source: through the editor's own text, as a keystroke does. */
function typeIn(was: string, now: string) {
  const content = document.querySelector('.cm-content') as unknown as { cmTile?: { view?: EditorLike }; cmView?: { view?: EditorLike; rootView?: { view: EditorLike } } }
  const view = content.cmTile?.view ?? content.cmView?.view ?? content.cmView?.rootView?.view
  const from = view!.state.doc.toString().indexOf(was)
  view!.dispatch({ changes: { from, to: from + was.length, insert: now }, userEvent: 'input.type' })
}
interface EditorLike { state: { doc: { toString(): string } }; dispatch(tr: unknown): void }

