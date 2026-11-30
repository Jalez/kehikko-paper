import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { TICKET, answerAt } from '../doors.ts'
import { changesBetween } from '../latex/changes.ts'
import type { Proposal } from '../latex/propose.ts'
import { wordsOf } from '../latex/seen.ts'
import { paperState } from '../machine.ts'
import { forgetAllProposals, restartProposals } from '../proposals.ts'
import { forgetReview } from '../review.ts'
import { standIn } from '../src/api.ts'
import { App } from '../src/app.tsx'
import { SourceEditor, type EditorProps, type InlineSuggestion } from '../src/editor/source-editor.tsx'
import type { PreviewProps } from '../src/pdf/pdf-view.tsx'
import { placement } from '../src/suggestions.ts'
import { press } from './menu.ts'

/**
 * A change is drawn as what differs, old and new together, in the source (#90):
 * an agent's suggestion and a change found in the files alike. The real editor;
 * and for the last part the real page and the real doors over a file as 2.24
 * kept it.
 */

const props = (value: string, suggestions: InlineSuggestion[], over: Partial<EditorProps> = {}): EditorProps => ({
  value, suggestions, onChange() {}, onSelect() {}, onSave() {}, jump: null, mark: null, problems: [], theme: 'light', drafts: new Map(), ...over,
})
const settle = (ms = 5) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })
const draw = async (value: string, suggestions: InlineSuggestion[], over: Partial<EditorProps> = {}) => {
  const out = render(<SourceEditor {...props(value, suggestions, over)} />)
  await settle()
  return { ...out, view: EditorView.findFromDOM(out.container.querySelector('.cm-editor') as HTMLElement)! }
}
const base = { after: false, current: false, armed: false, why: 'Why.', revisions: 0, count: 1, tag: true, editing: false, found: 0, adjusted: false }
/** An agent's suggestion of `put` for `find`. */
const staged = (text: string, id: string, find: string, put: string, extra: Partial<InlineSuggestion> = {}): InlineSuggestion => {
  const from = text.indexOf(find)
  return { ...base, id, key: `p:${id}`, from, to: from + find.length, replacement: put, proposed: put, kind: 'staged', ...extra }
}
/** A change in the file: `now` stands there, `was` did. */
const onDisk = (text: string, id: string, now: string, was: string, at = text.indexOf(now)): InlineSuggestion => ({ ...base, id, key: `p:${id}`, from: at, to: at + now.length, replacement: was, proposed: was, kind: 'disk' })

const gone = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-sugg-gone="${id}"]`)].map((el) => el.textContent)
const come = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-sugg-come="${id}"]`)].map((el) => el.textContent)
const tag = (id: string) => document.querySelector<HTMLElement>(`[data-sugg-tag="${id}"]`)
/** What a line reads as, with what leaves as [-…-] and what comes as [+…+], and the tags left out. */
const reads = (line = 0): string => {
  const read = (node: Node): string => {
    if (node.nodeType === 3) return node.textContent ?? ''
    const el = node as HTMLElement
    if (el.hasAttribute?.('data-sugg-tag') || el.tagName === 'IMG') return ''
    const inner = [...el.childNodes].map(read).join('')
    return el.hasAttribute?.('data-sugg-gone') ? `[-${inner}-]` : el.hasAttribute?.('data-sugg-come') ? `[+${inner}+]` : inner
  }
  return read(document.querySelectorAll('.cm-line')[line]!)
}

let root = ''
beforeEach(() => {
  document.dispatchEvent = (event: Event) => (event.type === 'selectionchange' ? true : EventTarget.prototype.dispatchEvent.call(document, event))
})
afterEach(() => {
  cleanup()
  delete (document as { dispatchEvent?: unknown }).dispatchEvent
})

describe('a suggestion', () => {
  const TEXT = 'Before it. The päivä has a tpyo in it, as everybody sees. After it.'
  test('old and new together where they stand, and the rest of the passage plain', async () => {
    await draw(TEXT, [staged(TEXT, 's', 'The päivä has a tpyo in it, as everybody sees.', 'The päivä has a typo in it, as everyone sees.')])
    expect(reads()).toBe('Before it. The päivä has a [-tpyo-][+typo+] in it, as [-everybody-][+everyone+] sees. After it.')
  })
  test('that only adds paints nothing as removed', async () => {
    await draw(TEXT, [staged(TEXT, 's', 'has a tpyo in it', 'still has a tpyo in all of it')])
    expect(gone('s')).toEqual([])
    expect(reads()).toBe('Before it. The päivä [+still +]has a tpyo in[+ all of+] it, as everybody sees. After it.')
  })
  test('put in at a place with no words of its own', async () => {
    await draw(TEXT, [staged(TEXT, 's', 'After', ' Put in.', { to: TEXT.indexOf('After') })])
    expect(reads()).toBe('Before it. The päivä has a tpyo in it, as everybody sees. [+ Put in.+]After it.')
  })
  test('that only removes shows what it removes, and nothing as added', async () => {
    await draw(TEXT, [staged(TEXT, 's', 'The päivä has a tpyo in it, as everybody sees. ', '')])
    expect(gone('s').join('')).toBe('The päivä has a tpyo in it, as everybody sees. ')
    expect(come('s')).toEqual([])
  })
  test('that changes several lines shows each where it is', async () => {
    const text = 'One line here.\nTwo lines here.\n\nAnd a third.'
    await draw(text, [staged(text, 's', text, 'One line there.\nTwo lines here.\n\nAnd the third, with more.\nAnd a fourth.')])
    expect(reads(0)).toBe('One line [-here-][+there+].')
    expect(reads(1)).toBe('Two lines here.')
    expect(reads(3)).toContain('And [-a-][+the+] third')
    expect(come('s').join('')).toContain('And a fourth')
  })
  test('a break that comes or goes is something to see', async () => {
    const text = 'One. Two.\n\nThree.'
    await draw(text, [staged(text, 's', 'One. Two.', 'One.\n\nTwo.'), staged(text, 't', 'Two.\n\nThree.', 'Two. Three.', { from: text.indexOf('Two') })])
    expect(come('s')).toEqual(['¶'])
    expect(gone('t').join('')).toContain('¶')
  })
  test('whose lines are only broken elsewhere says so, and one that changes words too says that', async () => {
    const text = 'One two\nthree four.'
    const { rerender } = await draw(text, [staged(text, 's', text, 'One\ntwo three four.')])
    expect(gone('s').concat(come('s'))).toEqual([])
    expect(tag('s')!.textContent).toContain('only where the lines are broken changes')
    rerender(<SourceEditor {...props(text, [staged(text, 's', text, 'One\ntwo three five.')])} />)
    await settle()
    expect(tag('s')!.textContent).toContain('its lines are broken elsewhere too')
    expect(reads(1)).toBe('three [-four-][+five+].')
  })
  test('in verbatim every space counts, which is known from what stands before the passage', async () => {
    const text = '\\begin{verbatim}\na b\nc\n\\end{verbatim}'
    await draw(text, [staged(text, 's', 'a b\nc', 'a\nb c')])
    expect(gone('s').length + come('s').length).toBeGreaterThan(0)
    expect(tag('s')!.textContent).not.toContain('lines are broken')
  })
  test('markup, a formula and a table', async () => {
    const text = 'See \\cite{a,b} and $x+1$.\nCows & 12 & 13 \\\\'
    await draw(text, [staged(text, 's', 'See \\cite{a,b} and then $x+1$.'.replace(' then', ''), 'See \\cite{a,c} and so on, or $x+2$.'), staged(text, 't', 'Cows & 12 & 13 \\\\', 'Cows & 13 & 14 \\\\')])
    expect(gone('s').join('|')).toContain('\\cite{a,b}')
    expect(come('s').join('|')).toContain('$x+2$')
    expect(reads(1)).toBe('Cows & [-12-][+13+] & [-13-][+14+] \\\\')
  })
  test('is never the colour alone: del and ins, and said to a screen reader', async () => {
    await draw(TEXT, [staged(TEXT, 's', 'a tpyo', 'a typo'), { ...onDisk(TEXT, 'd', 'After it', 'Behind it') }])
    for (const id of ['s', 'd']) {
      const [was, put] = [document.querySelector(`[data-sugg-gone="${id}"]`)!, document.querySelector(`[data-sugg-come="${id}"]`)!]
      expect(was.tagName).toBe('DEL')
      expect(was.getAttribute('aria-roledescription')).toBe('removed')
      expect(put.tagName).toBe('INS')
      expect(put.getAttribute('aria-roledescription')).toBe('added')
    }
    const css = readFileSync(join(import.meta.dirname, '..', 'src', 'index.css'), 'utf8')
    expect(/\.cm-diff-gone \{[^}]*line-through/.test(css)).toBe(true)
    expect(/\.cm-diff-come \{[^}]*underline/.test(css)).toBe(true)
  })
  test('what it says is text, never markup', async () => {
    await draw(TEXT, [staged(TEXT, 's', 'a tpyo', 'a <img src=x onerror=1>')])
    expect(document.querySelector('[data-sugg-come] img')).toBeNull()
    expect(come('s').join('')).toContain('<img')
  })
  test('is drawn anew when its words are, and not otherwise', async () => {
    const one = staged(TEXT, 's', 'a tpyo', 'a typo')
    const { rerender } = await draw(TEXT, [one])
    const el = document.querySelector('ins[data-sugg-come="s"]')
    rerender(<SourceEditor {...props(TEXT, [{ ...one, why: 'Another.', check: { state: 'ok', says: 'Compiles.' } }])} />)
    await settle()
    expect(document.querySelector('ins[data-sugg-come="s"]')).toBe(el)
    rerender(<SourceEditor {...props(TEXT, [{ ...one, replacement: 'a slip' }])} />)
    await settle()
    expect(come('s')).toEqual(['slip'])
  })
  test('pressed on in either, it is the one answered, and the caret goes into it', async () => {
    const picked: string[] = []
    const { view } = await draw(TEXT, [staged(TEXT, 's', 'has a tpyo in', 'has a typo in')], { onPickSuggestion: (id) => picked.push(id) })
    for (const what of ['del', 'ins']) act(() => { fireEvent.mouseDown(document.querySelector(`${what}[data-sugg="s"]`)!) })
    expect(picked).toEqual(['s', 's'])
    const at = TEXT.indexOf('has a tpyo in')
    expect(view.state.selection.main.head).toBeGreaterThanOrEqual(at)
    expect(view.state.selection.main.head).toBeLessThanOrEqual(at + 13)
    expect(view.state.doc.toString()).toBe(TEXT)
  })
  test('held back, or filed without the words it quotes: no diff is guessed, and nothing to edit', async () => {
    await draw(TEXT, [staged(TEXT, 'h', 'a tpyo in it', 'a typo in it', { held: 'changed' }), staged(TEXT, 'o', 'Before', 'Ahead', { noEdit: true })])
    expect(gone('h').concat(come('h'))).toEqual([])
    expect(tag('h')!.querySelector('[data-sugg-open]')).toBeNull()
    expect(tag('o')!.querySelector('[data-sugg-open]')).toBeNull()
    expect(reads()).toContain('[-Before-][+Ahead+]')
  })
  test('the buttons come after the words put in, also where there are none of its own', async () => {
    await draw(TEXT, [staged(TEXT, 's', 'After', 'Put in. ', { to: TEXT.indexOf('After') }), staged(TEXT, 't', 'a tpyo', 'a typo')])
    for (const id of ['s', 't']) {
      const last = [...document.querySelectorAll(`ins[data-sugg-come="${id}"]`)].at(-1)!
      expect(last.compareDocumentPosition(tag(id)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })
  test('a long one put in has its buttons at both ends', async () => {
    await draw(TEXT, [staged(TEXT, 's', 'After', 'A sentence that goes on. '.repeat(40), { to: TEXT.indexOf('After') })])
    expect(document.querySelectorAll('[data-sugg-tag="s"] [data-sugg-answer="accept"]')).toHaveLength(2)
    const [first] = document.querySelectorAll('[data-sugg-tag="s"]')
    expect(first!.compareDocumentPosition(document.querySelector('ins[data-sugg-come="s"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('a change in the files', () => {
  const TEXT = 'Before it. The new words are here. After it.'
  test('looks the same: what was there struck through, what is there after it', async () => {
    await draw(TEXT, [onDisk(TEXT, 'd', 'The new words are here', 'The old words are here')])
    expect(reads()).toBe('Before it. The [-old-][+new+] words are here. After it.')
  })
  test('that took words away shows them where they stood', async () => {
    await draw(TEXT, [onDisk(TEXT, 'd', '', 'A sentence that is gone. ', TEXT.indexOf('After'))])
    expect(reads()).toBe('Before it. The new words are here. [-A sentence that is gone. -]After it.')
    expect(tag('d')!.querySelector('[data-sugg-answer="reject"]')).not.toBeNull()
  })
  test('that put words in paints nothing as removed', async () => {
    await draw(TEXT, [onDisk(TEXT, 'd', 'The new words are here. ', '')])
    expect(gone('d')).toEqual([])
    expect(come('d').join('')).toBe('The new words are here. ')
  })
  test('several paragraphs gone are all there to read', async () => {
    const was = 'One paragraph.\n\nAnother one,\nof two lines.\n\n'
    await draw(TEXT, [onDisk(TEXT, 'd', '', was, 0)])
    expect(gone('d').join('')).toBe(was)
  })
  test('has nothing to edit but the text itself, and typing in it is typing', async () => {
    const heard: string[] = []
    const { view } = await draw(TEXT, [onDisk(TEXT, 'd', 'The new words', 'Those words')], { onChange: (text) => heard.push(text) })
    expect(tag('d')!.querySelector('[data-sugg-open]')).toBeNull()
    act(() => { view.dispatch({ changes: { from: TEXT.indexOf('new') + 3, insert: 'er' }, userEvent: 'input.type' }) })
    expect(heard).toEqual([TEXT.replace('new', 'newer')])
  })
})

describe('several at once', () => {
  const TEXT = 'A claim with a tpyo in it, and more.'
  test('over the same words are all drawn, each with its own', async () => {
    await draw(TEXT, [staged(TEXT, 'a', 'A claim with a tpyo in it', 'A point with a tpyo in it'), staged(TEXT, 'b', 'a tpyo in', 'a typo in'), onDisk(TEXT, 'd', 'and more', 'and less')])
    expect([gone('a'), come('a')]).toEqual([['claim'], ['point']])
    expect([gone('b'), come('b')]).toEqual([['tpyo'], ['typo']])
    expect([gone('d'), come('d')]).toEqual([['less'], ['more']])
  })
  test('one under the box of another is still answerable', async () => {
    await draw(TEXT, [staged(TEXT, 'a', 'A claim with a tpyo in it', 'A point with a tpyo in it', { after: true }), staged(TEXT, 'b', 'a tpyo in', 'a typo in')])
    expect(document.querySelector('[data-sugg-edit="a"]')).not.toBeNull()
    for (const id of ['a', 'b']) expect(tag(id)!.querySelector('[data-sugg-answer="accept"]')).not.toBeNull()
  })
  test('three hundred of them are drawn quickly, and again on a keystroke', async () => {
    const line = (n: number) => `Line ${n} says that the thing is old, and that it is so for a while yet to come.`
    const text = Array.from({ length: 300 }, (_, n) => line(n)).join('\n')
    const list = Array.from({ length: 300 }, (_, n) => staged(text, `s${n}`, line(n), line(n).replace('old', 'new').replace('a while', 'ages')))
    const started = performance.now()
    const { rerender } = await draw(text, list)
    rerender(<SourceEditor {...props(text, list.map((one) => ({ ...one })))} />)
    await settle()
    expect(performance.now() - started).toBeLessThan(6000)
    expect(gone('s0')).toEqual(['old', 'a while'])
  }, 20_000)
})

describe('read clean', () => {
  const TEXT = 'Before it. The new words are here. After it.'
  test('a suggestion reads as it would, a change in the files as it does, and nothing of what leaves is shown', async () => {
    await draw(TEXT, [staged(TEXT, 's', 'Before it', 'Ahead of it', { clean: true }), { ...onDisk(TEXT, 'd', 'new words', 'old words'), clean: true }])
    expect(gone('s').concat(gone('d'), come('s'), come('d'))).toEqual([])
    expect(reads()).toBe('Ahead of it. The new words are here. After it.')
    expect(document.querySelector('textarea')).toBeNull()
    for (const id of ['s', 'd']) expect(tag(id)!.querySelector('[data-sugg-answer="accept"]')).not.toBeNull()
  })
  test('its Edit still opens the box', async () => {
    await draw(TEXT, [staged(TEXT, 's', 'Before it', 'Ahead of it', { clean: true, after: true })])
    expect(document.querySelector<HTMLTextAreaElement>('[data-sugg-edit="s"]')!.value).toBe('Ahead of it')
  })
})

/**
 * The file as 2.24 wrote it, made by 2.24.0's own doors over an invented paper
 * (`fixtures/kept-2.24`): a group of six, one of each way of being out of date,
 * one revised, two versions of the same words, one from before the quoted
 * passage was kept, and the three ways of being answered. Nothing about how a
 * change is drawn may touch it: the previous version is the way back.
 */
describe('what 2.24 kept', () => {
  const EPIC = 'a-paper'
  const FIXTURE = join(import.meta.dirname, 'fixtures', 'kept-2.24')
  const fetchWas = globalThis.fetch
  let project = ''
  let store = ''
  let posted: string[] = []

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'kehikko-paper-kept224-')))
    project = join(root, 'work')
    const paper = join(project, '.kehikot', 'paper', EPIC)
    mkdirSync(paper, { recursive: true })
    cpSync(join(FIXTURE, 'main.tex'), join(paper, 'main.tex'))
    forgetAllProposals()
    store = join(paperState(project, EPIC), 'suggestions.json')
    mkdirSync(dirname(store), { recursive: true })
    cpSync(join(FIXTURE, 'suggestions.json'), store)
    restartProposals()
    posted = []
    ;(window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(`http://127.0.0.1:7870/app?project=${encodeURIComponent(project)}&epic=${EPIC}`)
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), 'http://127.0.0.1:7870')
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'POST') posted.push(url.pathname)
      if (url.pathname === '/api/build') return new Response(JSON.stringify({ ok: true, build: { engine: null, engines: [], how: '', running: false, last: null, pdf: null } }), { headers: { 'content-type': 'application/json' } })
      const reply = answerAt(method, url.pathname, url.searchParams, body, TICKET)
      return new Response(JSON.stringify(reply?.body ?? { ok: false }), { status: reply?.status ?? 404, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
  })
  afterEach(() => {
    cleanup()
    globalThis.fetch = fetchWas
    standIn(null)
    forgetAllProposals()
    forgetReview(project, EPIC)
    rmSync(root, { recursive: true, force: true })
  })
  const bytes = () => readFileSync(store, 'utf8')
  const kept = readFileSync(join(FIXTURE, 'suggestions.json'), 'utf8')
  const list = () => answerAt('GET', '/api/proposals', new URLSearchParams({ epic: EPIC, project }), null)!.body as unknown as { proposals: Proposal[]; unread: string | null }
  const Stub = (_: PreviewProps) => <div data-testid="preview" />

  test('read, drawn, walked, read clean, edited and saved again: byte for byte the same', async () => {
    const { proposals, unread } = list()
    expect(unread).toBeNull()
    const records = (JSON.parse(kept) as { pending: Proposal[] }).pending
    expect(proposals.map((p) => p.id).sort()).toEqual(records.map((p) => p.id).sort())
    expect(proposals.map((p) => p.held).filter(Boolean).sort()).toEqual(['ambiguous', 'changed', 'gone'])
    render(<App editor={SourceEditor} preview={Stub} saveDelay={15} settle={5} />)
    const drawable = proposals.filter((p) => p.held !== 'gone')
    /* Of the versions of a passage the one shown is drawn. */
    const passages = new Set(drawable.map((p) => p.alt ?? p.id)).size
    expect(passages).toBeLessThan(drawable.length)
    await waitFor(() => expect(new Set([...document.querySelectorAll('[data-sugg-tag]')].map((el) => el.getAttribute('data-sugg-tag'))).size).toBe(passages))
    const of = (text: string) => records.find((p) => p.asked?.find === text || p.was_text === text)!.id
    expect([gone(of('\\section{First part}')).join('|'), come(of('\\section{First part}')).join('|')]).toEqual(['First', 'The first'])
    expect([gone(of('Cows & 12')), come(of('Cows & 12'))]).toEqual([['12'], ['13']])
    expect([gone(of('last')), come(of('last'))]).toEqual([['last'], ['final']])
    for (let i = 0; i < 6; i++) {
      press('sg-next')
      await settle(15)
    }
    press('clean', true)
    await settle(20)
    press('clean', false)
    press('sg-edit')
    await settle(20)
    press('sg-edit')
    await settle(20)
    expect(posted.filter((path) => path === '/api/proposal' || path === '/api/review')).toEqual([])
    expect(bytes()).toBe(kept)
    /* A write of the whole list, changing nothing in it: what an older version reads afterwards. */
    const one = proposals.find((p) => !p.held && p.asked)!
    expect(answerAt('POST', '/api/review', new URLSearchParams({ epic: EPIC, project }), { action: 'why', id: one.id, why: one.why }, TICKET)!.status).toBe(200)
    expect(bytes()).toBe(kept)
    restartProposals()
    list()
    expect(bytes()).toBe(kept)
  }, 15_000)

  test('answered, what was drawn is what is written: the passage as it would read', () => {
    /* One of them quotes the words another changes, and changes words that touch them: out of date once that is accepted (2.25.1). */
    const left: string[] = []
    for (const p of list().proposals.filter((one) => !one.held && one.asked && !one.group && !one.alt)) {
      const main = join(project, '.kehikot', 'paper', EPIC, 'main.tex')
      const before = readFileSync(main, 'utf8')
      if (list().proposals.find((one) => one.id === p.id)!.held) {
        left.push(p.asked!.find)
        const seen = Object.fromEntries(list().proposals.map((one) => [one.id, wordsOf(one)]))
        expect(answerAt('POST', '/api/proposal', new URLSearchParams({ epic: EPIC, project }), { id: p.id, decision: 'accept', seen }, TICKET)!.status).toBe(409)
        expect(readFileSync(main, 'utf8')).toBe(before)
        continue
      }
      const at = placement(list().proposals.find((one) => one.id === p.id)!, before, '\n')!
      const reading = changesBetween(before.slice(at.from, at.to), at.replacement).map((s) => s.new).join('')
      const now = list().proposals
      const seen = Object.fromEntries(now.map((one) => [one.id, wordsOf(one)]))
      expect(answerAt('POST', '/api/proposal', new URLSearchParams({ epic: EPIC, project }), { id: p.id, decision: 'accept', seen }, TICKET)!.status).toBe(200)
      expect(readFileSync(main, 'utf8')).toBe(before.slice(0, at.from) + reading + before.slice(at.to))
    }
    expect(left).toEqual(['agents want'])
    expect(list().proposals.find((one) => one.asked?.find === 'agents want')!.held).toBe('gone')
    writeFileSync(store, kept)
  })
})
