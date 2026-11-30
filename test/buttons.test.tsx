import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { createHash } from 'node:crypto'

import { parseLatex } from '../latex/parse.ts'
import { standIn } from '../src/api.ts'
import { App } from '../src/app.tsx'
import { SourceEditor } from '../src/editor/source-editor.tsx'
import type { PreviewProps } from '../src/pdf/pdf-view.tsx'
import { groupMembers, placesOf, position, stepInGroup, stepPlace, stopsOf } from '../src/suggestions.ts'
import { press, row } from './menu.ts'

/**
 * Accept and Decline are there at every place of a change, whatever the page is
 * doing with it (#90). Seen: a group of six whose only buttons were on its first
 * place, a hundred lines above the one the person was at; and, while a suggestion
 * was being edited, a container that said "Suggestion 1 of 1" and offered
 * "Accept my version" and "Stop editing" with no Accept and no Decline in sight.
 *
 * The REAL editor, in the page: what is under test is what is drawn.
 */

const PROJECT = '/tmp/project'
/* Short: an editor with no layout draws only the first screenful it guesses at. */
const filler = (n: number) => `Filler ${n} that nobody changes.`
const LONG = 'A sentence that goes on. '.repeat(40).trim()
const MAIN = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\section{Intro}',
  'A claim with a tpyo in it.',
  filler(1),
  'The secnd place is here.',
  filler(2),
  'The thrid place is here.',
  filler(3),
  'One more wrod on its own.',
  '\\end{document}',
  '',
].join('\n')
const hashOf = (text: string) => createHash('sha256').update(text).digest('hex')

let disk = MAIN
let proposals: Record<string, unknown>[] = []
let posted: Record<string, unknown>[] = []
const fetchWas = globalThis.fetch

const suggest = (id: string, find: string, replace: string, extra: Record<string, unknown> = {}) => {
  const base = Buffer.from(MAIN.slice(0, MAIN.indexOf(find))).length
  return { id, file: 'main.tex', from: base, to: base + Buffer.from(find).length, text: replace, was_text: find, was: hashOf(MAIN), why: `Why ${id}.`, by: 'an agent', at: 1, asked: { find, replace }, ...extra }
}
const group = () => [
  suggest('p1', 'a tpyo in', 'a typo in', { group: 'g' }),
  suggest('p2', 'The secnd place', 'The second place', { group: 'g' }),
  suggest('p3', 'The thrid place', 'The third place', { group: 'g' }),
]
const lone = () => suggest('p4', 'more wrod on', 'more word on')

const paperNow = () => ({
  epic: 'a-paper', dir: `${PROJECT}/.kehikot/paper/a-paper`, title: null, author: null,
  blocks: parseLatex(disk, 'main.tex').blocks.map((block) => ({ ...block, file: 'main.tex' })),
  outline: [], files: ['main.tex'], hashes: { 'main.tex': hashOf(disk) }, figures: [],
})
function serve(path: string, body: Record<string, unknown> | null): [number, unknown] {
  const list = { ok: true, proposals, auto: false, jump: false, accepted: [], baseline: null, untracked: [], said: '' }
  if (path === '/api/changes') return [200, { ...list, standing: { at: 'nogit' }, hashes: { 'main.tex': hashOf(disk) } }]
  if (path === '/api/paper') return [200, { ok: true, paper: paperNow() }]
  if (path === '/api/source') return [200, { ok: true, source: disk, hash: hashOf(disk) }]
  if (path === '/api/build') return [200, { ok: true, build: { engine: null, engines: [], how: 'none', running: false, last: null, pdf: null } }]
  if (path === '/api/proposals' || path === '/api/review') return [200, list]
  if (path === '/api/uncommitted') return [200, { ok: true, standing: { at: 'nogit' }, hashes: { 'main.tex': hashOf(disk) } }]
  if (path === '/api/templates') return [200, { ok: true, templates: [] }]
  if (path === '/api/proposal') {
    posted.push(body!)
    const one = proposals.find((p) => p.id === body!.id)!
    proposals = proposals.filter((p) => p !== one && !(one.group && p.group === one.group))
    return [200, { ...list, proposals, paper: paperNow() }]
  }
  return [404, { ok: false, error: path }]
}

const Stub = (props: PreviewProps) => <div data-testid="preview" data-url={props.url ?? ''} />

beforeEach(() => {
  disk = MAIN
  proposals = []
  posted = []
  ;(window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(`http://127.0.0.1:7870/app?project=${encodeURIComponent(PROJECT)}&epic=a-paper`)
  /* A browser says `selectionchange` after the selection has changed; this DOM says it in the middle of it,
     which the editor rightly refuses to be updated in. */
  document.dispatchEvent = (event: Event) => (event.type === 'selectionchange' ? true : EventTarget.prototype.dispatchEvent.call(document, event))
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:7870')
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
    const [status, answer] = serve(url.pathname, body)
    return new Response(JSON.stringify(answer), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
})
afterEach(() => {
  cleanup()
  delete (document as { dispatchEvent?: unknown }).dispatchEvent
  globalThis.fetch = fetchWas
  standIn(null)
})

const tags = () => [...document.querySelectorAll<HTMLElement>('[data-sugg-tag]')]
const tag = (id: string) => document.querySelector<HTMLElement>(`[data-sugg-tag="${id}"]`)
const shown = (el: Element | null | undefined): el is HTMLElement => el instanceof HTMLElement && el.closest('[hidden]') === null
const accept = (id: string) => tag(id)?.querySelector<HTMLElement>('[data-sugg-answer="accept"]') ?? null
const decline = (id: string) => tag(id)?.querySelector<HTMLElement>('[data-sugg-answer="reject"]') ?? null
const mine = (id: string) => tag(id)?.querySelector<HTMLElement>('[data-sugg-mine]') ?? null
const box = (id: string) => document.querySelector<HTMLTextAreaElement>(`[data-sugg-edit="${id}"]`)
const note = (id: string) => tag(id)?.textContent ?? ''
const settle = (ms = 30) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })
const open = async (n: number) => {
  const view = render(<App editor={SourceEditor} preview={Stub} saveDelay={15} settle={5} />)
  await waitFor(() => expect(tags().length).toBeGreaterThan(0))
  await waitFor(() => expect(document.querySelectorAll('[data-sugg], [data-sugg-tag]').length).toBeGreaterThanOrEqual(n))
  return view
}
/** Walk to the place, then Header → Edit: the box is open on it. */
const edit = async (id: string, steps: number) => {
  for (let i = 0; i < steps; i++) {
    press('sg-next')
    await settle()
  }
  press('sg-edit')
  await waitFor(() => expect(box(id)).not.toBeNull())
  await settle()
}
const type = (id: string, text: string) => {
  const area = box(id)!
  act(() => {
    area.value = text
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('a group', () => {
  test('has Accept and Decline at every one of its places, and says which place each is', async () => {
    proposals = group()
    await open(3)
    for (const [n, id] of ['p1', 'p2', 'p3'].entries()) {
      await waitFor(() => expect(shown(accept(id))).toBe(true))
      expect(shown(decline(id))).toBe(true)
      expect(note(id)).toContain(`place ${n + 1} of 3`)
      /* Each place's own reason is beside it. */
      expect(tag(id)!.innerHTML + (tag(id)!.querySelector('input')?.value ?? '')).toContain(`Why ${id}.`)
    }
  })

  test('answered at its last place it is answered whole, once', async () => {
    proposals = group()
    await open(3)
    await waitFor(() => expect(accept('p3')).not.toBeNull())
    act(() => accept('p3')!.click())
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toMatchObject({ decision: 'accept' })
    expect(group().map((p) => p.id)).toContain(posted[0]!.id as string)
    await waitFor(() => expect(tags()).toHaveLength(0))
  })

  test('is said as its places, and Next and the tag’s own arrows step through them', async () => {
    proposals = group()
    await open(3)
    press('sg-next')
    await waitFor(() => expect(row('sg-next')!.textContent).toContain('1 of 3 places'))
    press('sg-next')
    await waitFor(() => expect(row('sg-next')!.textContent).toContain('2 of 3 places'))
    await settle()
    act(() => tag('p2')!.querySelector<HTMLElement>('[data-sugg-place="next"]')!.click())
    await waitFor(() => expect(row('sg-next')!.textContent).toContain('3 of 3 places'))
    await settle()
    act(() => tag('p3')!.querySelector<HTMLElement>('[data-sugg-place="prev"]')!.click())
    await waitFor(() => expect(row('sg-next')!.textContent).toContain('2 of 3 places'))
    press('sg-prev')
    await waitFor(() => expect(row('sg-next')!.textContent).toContain('1 of 3 places'))
  })

  test('one of whose places somebody else suggested other words for is still counted whole, at every place', async () => {
    const [p1, p2, p3] = group()
    proposals = [p1!, { ...p2!, alt: 'v' }, p3!, suggest('other', 'The secnd place', 'The 2nd place', { alt: 'v', at: 2 })]
    await open(3)
    for (const [n, id] of ['p1', 'p2', 'p3'].entries()) await waitFor(() => expect(note(id)).toContain(`3 changes · place ${n + 1} of 3`))
    expect(note('p2')).toContain('2 versions of these words')
    act(() => tag('p1')!.querySelector<HTMLElement>('[data-sugg-place="next"]')!.click())
    await waitFor(() => expect(row('sg-next')!.textContent).toContain('place 2 of 3'))
    await settle()
    act(() => tag('p2')!.querySelector<HTMLElement>('[data-sugg-place="next"]')!.click())
    await waitFor(() => expect(row('sg-next')!.textContent).toContain('place 3 of 3'))
    await settle()
    /* Where the other version is the one shown, going to the group's place shows the group's. */
    act(() => tag('p2')!.querySelector<HTMLElement>('[data-sugg-version]')!.click())
    await waitFor(() => expect(tag('other')).not.toBeNull())
    expect(note('other')).not.toContain('place')
    act(() => tag('p3')!.querySelector<HTMLElement>('[data-sugg-place="prev"]')!.click())
    await waitFor(() => expect(tag('p2')).not.toBeNull())
    await waitFor(() => expect(note('p2')).toContain('place 2 of 3'))
  })

  test('a suggestion on its own has no place to step to', async () => {
    proposals = [lone()]
    await open(1)
    expect(tag('p4')!.querySelector('[data-sugg-place]')).toBeNull()
    expect(note('p4')).not.toContain('place')
  })

  test('quotes that overlap: the buttons of the one under the other’s box are still drawn', async () => {
    proposals = [
      suggest('p1', 'A claim with a tpyo in it.', 'A point with a tpyo in it.', { group: 'g' }),
      suggest('p2', 'with a tpyo', 'with a typo', { group: 'g' }),
    ].map((p) => (p.id === 'p1' ? { ...p, from: MAIN.indexOf('claim'), to: MAIN.indexOf('claim') + 5, was_text: 'claim', text: 'point' } : { ...p, from: MAIN.indexOf('tpyo') + 1, to: MAIN.indexOf('tpyo') + 3, was_text: 'py', text: 'yp' }))
    await open(2)
    act(() => tag('p1')!.querySelector<HTMLElement>('[data-sugg-open]')!.click())
    await waitFor(() => expect(box('p1')).not.toBeNull())
    expect(shown(accept('p1'))).toBe(true)
    expect(shown(accept('p2'))).toBe(true)
    /* And the walk is not caught on the words both quote: the box of the first is what is open. */
    press('sg-prev')
    await settle()
    press('sg-next')
    await waitFor(() => expect(row('sg-next')!.textContent).toContain('1 of 2 places'))
    await settle()
    press('sg-next')
    await waitFor(() => expect(row('sg-next')!.textContent).toContain('2 of 2 places'))
    await settle()
    press('sg-next')
    await waitFor(() => expect(row('sg-next')!.textContent).toContain('1 of 2 places'))
  })

  test('a passage longer than a screenful has its buttons at both ends', async () => {
    disk = MAIN.replace(filler(1), LONG)
    proposals = [{ ...suggest('p1', filler(1), ''), to: MAIN.indexOf(filler(1)) + LONG.length, was: hashOf(disk), was_text: LONG, text: 'Short.', asked: { find: LONG, replace: 'Short.' } }]
    await open(1)
    await waitFor(() => expect(document.querySelectorAll('[data-sugg-tag="p1"] [data-sugg-answer="accept"]')).toHaveLength(2))
    expect(document.querySelectorAll('[data-sugg-tag="p1"] [data-sugg-answer="reject"]')).toHaveLength(2)
  })
})

describe('editing a suggestion', () => {
  test('at a place that is not the group’s first: Accept, Accept my version and Decline are beside the box', async () => {
    proposals = group()
    await open(3)
    await edit('p3', 3)
    expect(shown(accept('p3'))).toBe(true)
    expect(shown(mine('p3'))).toBe(true)
    expect(shown(decline('p3'))).toBe(true)
    expect(accept('p3')!.textContent).toContain('Accept as suggested')
    expect(mine('p3')!.textContent).toContain('Accept my version')
    expect(mine('p3')!.textContent).toContain('\u23CE')
    /* One decision: the group's other places say the same. */
    for (const id of ['p1', 'p2']) {
      expect(shown(accept(id))).toBe(true)
      expect(shown(mine(id))).toBe(true)
      expect(accept(id)!.textContent).toContain('Accept as suggested')
    }
  })

  test('Accept my version sends what was typed; Accept as suggested sends the agent’s; nothing is typed away by either', async () => {
    proposals = [lone()]
    await open(1)
    await edit('p4', 1)
    type('p4', 'more letters on')
    act(() => mine('p4')!.click())
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toMatchObject({ id: 'p4', decision: 'accept', replaces: { p4: 'more letters on' } })
    cleanup()

    proposals = [lone()]
    posted = []
    await open(1)
    await edit('p4', 1)
    type('p4', 'more letters on')
    act(() => accept('p4')!.click())
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toMatchObject({ id: 'p4', decision: 'accept' })
    expect(posted[0]!.replaces).toBeUndefined()
  })

  test('Decline declines while editing, with its reason field, and changes nothing else', async () => {
    proposals = [lone()]
    await open(1)
    await edit('p4', 1)
    act(() => decline('p4')!.click())
    expect(posted).toHaveLength(0)
    act(() => decline('p4')!.click())
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toMatchObject({ id: 'p4', decision: 'reject' })
  })

  test('Escape in the box leaves editing and declines nothing; what was typed is kept and still acceptable', async () => {
    proposals = [lone()]
    await open(1)
    await edit('p4', 1)
    type('p4', 'more letters on')
    act(() => { fireEvent.keyDown(box('p4')!, { key: 'Escape' }) })
    await waitFor(() => expect(row('sg-edit')!.textContent).toContain('Edit suggestion'))
    expect(posted).toHaveLength(0)
    expect(shown(accept('p4'))).toBe(true)
    expect(shown(decline('p4'))).toBe(true)
    /* The typed words are still shown, and still the author's to accept. */
    expect(box('p4')!.value).toBe('more letters on')
    expect(shown(mine('p4'))).toBe(true)
  })

  test('Escape with the focus anywhere else leaves editing too, even on one that was pressed on, and declines nothing', async () => {
    proposals = [lone()]
    await open(1)
    act(() => { fireEvent.mouseDown(document.querySelector('[data-sugg="p4"]')!) })
    await edit('p4', 0)
    act(() => { box('p4')!.blur() })
    act(() => { fireEvent.keyDown(document.querySelector('.cm-content')!, { key: 'Escape' }) })
    await waitFor(() => expect(row('sg-edit')!.textContent).toContain('Edit suggestion'))
    await settle()
    expect(posted).toHaveLength(0)
    expect(shown(decline('p4'))).toBe(true)
    /* Nor does it need the editor: the focus may be nowhere, as in a container just opened. */
    await edit('p4', 0)
    act(() => { box('p4')!.blur() })
    act(() => { fireEvent.keyDown(document.body, { key: 'Escape' }) })
    await waitFor(() => expect(row('sg-edit')!.textContent).toContain('Edit suggestion'))
    expect(posted).toHaveLength(0)
  })

  test('a box left with words in it still says whose words are whose as it is typed in', async () => {
    proposals = [...group(), lone()]
    await open(4)
    act(() => tag('p4')!.querySelector<HTMLElement>('[data-sugg-open]')!.click())
    await waitFor(() => expect(box('p4')).not.toBeNull())
    type('p4', 'more')
    act(() => { fireEvent.keyDown(box('p4')!, { key: 'Escape' }) })
    await waitFor(() => expect(row('sg-edit')!.textContent).toContain('Edit suggestion'))
    expect(box('p4')!.value).toBe('more')
    type('p4', 'more letters on')
    expect(shown(mine('p4'))).toBe(true)
    expect(accept('p4')!.textContent).toContain('Accept as suggested')
    type('p4', 'more word on')
    expect(shown(mine('p4'))).toBe(false)
    expect(accept('p4')!.textContent).toContain('Accept change')
  })

  test('clicking away leaves editing; clicking in the box or on its own buttons and reason does not', async () => {
    proposals = [lone()]
    await open(1)
    await edit('p4', 1)
    act(() => { fireEvent.click(box('p4')!) })
    act(() => { fireEvent.click(tag('p4')!) })
    await settle()
    expect(row('sg-edit')!.textContent).toContain('Stop editing')
    act(() => { fireEvent.click(document.querySelector('.cm-line')!) })
    await waitFor(() => expect(row('sg-edit')!.textContent).toContain('Edit suggestion'))
    /* Nothing had been typed: the passage reads as it did. */
    await waitFor(() => expect(box('p4')).toBeNull())
    expect(shown(accept('p4'))).toBe(true)
    expect(shown(decline('p4'))).toBe(true)
    expect(shown(mine('p4'))).toBe(false)
    expect(accept('p4')!.textContent).toContain('Accept change')
    expect(posted).toHaveLength(0)
  })

  test('walking on leaves editing, and the header’s Accept is the one walked to', async () => {
    proposals = [...group(), lone()]
    await open(4)
    await edit('p1', 1)
    press('sg-next')
    await waitFor(() => expect(row('sg-next')!.textContent).toContain('1 of 2 · place 2 of 3'))
    expect(row('sg-accept')!.textContent).toContain('Accept suggestion')
    expect(box('p1')).toBeNull()
  })

  test('the tag’s Edit opens the box with the caret in it, and Close puts it away with what was typed kept', async () => {
    proposals = [...group(), lone()]
    await open(4)
    const edit4 = () => tag('p4')!.querySelector<HTMLElement>('[data-sugg-open]')!
    expect(edit4().textContent).toBe('Edit')
    act(() => edit4().click())
    /* As a boolean: written out, two elements of a page take longer to compare than there is to wait. */
    await waitFor(() => expect(document.activeElement === box('p4') && box('p4') !== null).toBe(true))
    expect(box('p4')!.value).toBe('more word on')
    expect(edit4().textContent).toBe('Close')
    expect(row('sg-edit')!.textContent).toContain('Stop editing')
    type('p4', 'more letters on')
    act(() => edit4().click())
    await waitFor(() => expect(box('p4')).toBeNull())
    expect(row('sg-edit')!.textContent).toContain('Edit suggestion')
    /* What differs is drawn again, as the agent has it; and the author's words are still to be had. */
    expect(document.querySelector('del[data-sugg-gone="p4"]')!.textContent).toBe('wrod')
    expect(document.querySelector('ins[data-sugg-come="p4"]')!.textContent).toBe('word')
    expect(shown(mine('p4'))).toBe(true)
    act(() => edit4().click())
    await waitFor(() => expect(box('p4')!.value).toBe('more letters on'))
    /* Only this one's box: the others are as they were. */
    for (const id of ['p1', 'p2', 'p3']) expect(box(id)).toBeNull()
    expect(posted).toHaveLength(0)
  })

  test('a box the caret goes into is being edited: the header says whose words Accept takes', async () => {
    proposals = [...group(), lone()]
    await open(4)
    act(() => tag('p4')!.querySelector<HTMLElement>('[data-sugg-open]')!.click())
    await waitFor(() => expect(box('p4')).not.toBeNull())
    act(() => { box('p4')!.focus() })
    await waitFor(() => expect(row('sg-accept')!.textContent).toContain('Accept my version'))
    type('p4', 'more letters on')
    press('sg-accept')
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toMatchObject({ id: 'p4', replaces: { p4: 'more letters on' } })
  })

  test('the container opened again mid-edit shows Accept and Decline', async () => {
    proposals = group()
    const first = await open(3)
    await edit('p2', 2)
    first.unmount()
    await open(3)
    for (const id of ['p1', 'p2', 'p3']) {
      await waitFor(() => expect(shown(accept(id))).toBe(true))
      expect(shown(decline(id))).toBe(true)
    }
    expect(row('sg-accept')!.textContent).toContain('Accept suggestion')
  })

  test('an editor that comes into being mid-edit (scrolled back, shown again) draws the box and all three buttons', async () => {
    const at = MAIN.indexOf('more wrod on')
    const one = { id: 'p4', key: 'p:p4', from: at, to: at + 12, replacement: 'more word on', after: true, current: true, armed: false, why: 'w', revisions: 0, count: 1, tag: true, editing: true, mine: true, proposed: 'more word on', kind: 'staged' as const, found: 0, adjusted: false }
    const props = { value: MAIN, onChange() {}, onSelect() {}, onSave() {}, jump: null, mark: null, problems: [], theme: 'light' as const, suggestions: [one], drafts: new Map([['p4', 'more letters on']]) }
    for (let i = 0; i < 2; i++) {
      render(<SourceEditor {...props} />)
      await settle()
      expect(box('p4')!.value).toBe('more letters on')
      for (const button of [accept('p4'), mine('p4'), decline('p4')]) expect(shown(button)).toBe(true)
      cleanup()
    }
  })

  test('the box takes the caret once, when editing begins: drawn again it does not take it back', async () => {
    const at = MAIN.indexOf('more wrod on')
    const one = { id: 'p9', key: 'p:p9', from: at, to: at + 12, replacement: 'more word on', after: true, current: true, armed: false, why: 'w', revisions: 0, count: 1, tag: true, editing: true, mine: true, proposed: 'more word on', kind: 'staged' as const, found: 0, adjusted: false }
    const props = { value: MAIN, onChange() {}, onSelect() {}, onSave() {}, jump: null, mark: null, problems: [], theme: 'light' as const, drafts: new Map<string, string>() }
    const draw = (over: object) => <><SourceEditor {...props} suggestions={[{ ...one, ...over }]} /><button id="away" /></>
    const view = render(draw({}))
    await settle()
    expect(document.activeElement).toBe(box('p9'))
    act(() => { document.querySelector<HTMLElement>('#away')!.focus() })
    view.rerender(draw({ current: false }))
    await settle()
    expect(document.activeElement?.id).toBe('away')
    /* Edited again, it is gone to again. */
    view.rerender(draw({ current: false, editing: false, mine: false }))
    await settle()
    view.rerender(draw({ current: false }))
    await settle()
    expect(document.activeElement).toBe(box('p9'))
  })

  test('one whose text moved away under it is not left as an invisible edit', async () => {
    proposals = [lone()]
    await open(1)
    await edit('p4', 1)
    disk = MAIN.replace('One more wrod on its own.', 'Gone.')
    proposals = [{ ...lone(), held: 'gone', from: 0, to: 0, was_text: '' }]
    /* Any answer of the server's brings the list: here, the one to a reason written on the tag. */
    const why = tag('p4')!.querySelector<HTMLInputElement>('input[data-sugg-why]')!
    why.value = 'Another reason.'
    act(() => { why.dispatchEvent(new Event('input', { bubbles: true })) })
    act(() => { why.dispatchEvent(new Event('blur')) })
    await waitFor(() => expect(tags()).toHaveLength(0))
    await waitFor(() => expect(row('sg-edit')!.textContent).toContain('Edit suggestion'), { timeout: 4000 })
    expect(posted).toHaveLength(0)
  }, 10_000)
})

describe('places', () => {
  const p = (id: string, from: number, extra: Record<string, unknown> = {}) => ({ id, file: 'main.tex', from, to: from + 1, text: 'x', was_text: 'a', was: 'h', why: '', by: 'a', at: from, ...extra }) as never
  const stops = stopsOf([p('a', 1), p('g2', 30, { group: 'g' }), p('g1', 10, { group: 'g' }), p('v1', 50, { alt: 'v' }), p('v2', 50, { alt: 'v' })], ['main.tex'])

  test('a group’s members each, versions of one passage once', () => {
    expect(placesOf(stops).map((one) => one.member.id)).toEqual(['a', 'g1', 'g2', 'v1'])
  })
  test('one step at a time, wrapping, from nowhere at the ends', () => {
    const at = (id: string | null, by: 1 | -1) => stepPlace(stops, id, by)?.member.id
    expect(at('a', 1)).toBe('g1')
    expect(at('g1', 1)).toBe('g2')
    expect(at('g2', 1)).toBe('v1')
    expect(at('v2', 1)).toBe('a')
    expect(at('v2', -1)).toBe('g2')
    expect(at('a', -1)).toBe('v1')
    expect(at(null, 1)).toBe('a')
    expect(at(null, -1)).toBe('v1')
    expect(stepPlace([], null, 1)).toBeNull()
  })
  test('what is said', () => {
    expect(position(stops, 'g:g', 'g2')).toBe('2 of 3 · place 2 of 2')
    expect(position(stops, 'p:a', 'a')).toBe('1 of 3')
    expect(position([stops[1]!], 'g:g', 'g1')).toBe('1 of 2 places')
    expect(position([stops[2]!], 'a:v', 'v1')).toBe('1 of 1')
    expect(position(stops, 'nope', 'a')).toBeNull()
  })
  /* The member's stop is the versions' one, so the group's own is left with the others: two stops of one answer. */
  describe('a group of three, whose second place somebody else suggested other words for', () => {
    const tied = stopsOf([p('g1', 10, { group: 'g' }), p('g2', 30, { group: 'g', alt: 'v', at: 30 }), p('other', 30, { alt: 'v', at: 31 }), p('g3', 50, { group: 'g' })], ['main.tex'])
    const of = (id: string) => tied.flatMap((s) => s.members).find((m) => m.id === id)!
    test('is three places, at each of them', () => {
      for (const id of ['g1', 'g2', 'g3']) expect(groupMembers(tied, of(id)).map((m) => m.id)).toEqual(['g1', 'g2', 'g3'])
      expect(groupMembers(tied, of('other')).map((m) => m.id)).toEqual(['other'])
    })
    test('and says so', () => {
      expect(position(tied, 'g:g', 'g1')).toBe('1 of 2 · place 1 of 3')
      expect(position(tied, 'a:v', 'g2')).toBe('2 of 2 · place 2 of 3')
      expect(position(tied, 'g:g', 'g3')).toBe('1 of 2 · place 3 of 3')
      expect(position(tied, 'a:v', 'other')).toBe('2 of 2')
    })
    test('and its arrows go through all three', () => {
      const to = (id: string, by: 1 | -1) => { const at = stepInGroup(tied, id, by); return at && [at.stop.key, at.member.id] }
      expect(to('g1', 1)).toEqual(['a:v', 'g2'])
      expect(to('g2', 1)).toEqual(['g:g', 'g3'])
      expect(to('g3', 1)).toEqual(['g:g', 'g1'])
      expect(to('g1', -1)).toEqual(['g:g', 'g3'])
      expect(to('other', 1)).toBeNull()
      expect(to('nobody', 1)).toBeNull()
    })
  })
})
