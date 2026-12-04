import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { checksOn } from '../compile/check.ts'
import { TICKET, answerAt } from '../doors.ts'
import type { Proposal } from '../latex/propose.ts'
import { paperState } from '../machine.ts'
import { forgetAllProposals, outcomesFor, restartProposals } from '../proposals.ts'
import { forgetReview } from '../review.ts'
import { standIn } from '../src/api.ts'
import { App } from '../src/app.tsx'
import { SourceEditor, type EditorProps } from '../src/editor/source-editor.tsx'
import type { PreviewProps } from '../src/pdf/pdf-view.tsx'
import { desk, until } from './fake-engine.ts'
import { options, pane, press, row as item } from './menu.ts'
import { seenNow } from './seen-now.ts'

/**
 * The list of every change (2.26.0, #90), in the page: the real editor beside
 * it, the real doors behind it, a file on a disk.
 */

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
let posted: { path: string; body: Record<string, unknown>; status: number }[] = []
/** Called before a door answers, by path. */
let meanwhile: Record<string, () => void> = {}
let answers: typeof answerAt = answerAt
const fetchWas = globalThis.fetch

const main = () => join(project, '.kehikot', 'paper', EPIC, 'main.tex')
const disk = () => readFileSync(main(), 'utf8')
const write = (text: string, file = 'main.tex') => {
  const at = join(dirname(main()), file)
  mkdirSync(dirname(at), { recursive: true })
  writeFileSync(at, text)
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kehikko-paper-changes-')))
  project = join(root, 'work')
  write(SOURCE)
  forgetAllProposals()
  posted = []
  asked = []
  kept = 0
  meanwhile = {}
  answers = answerAt
  address(project, EPIC)
  document.dispatchEvent = (event: Event) => (event.type === 'selectionchange' ? true : EventTarget.prototype.dispatchEvent.call(document, event))
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:7870')
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
    const method = (init?.method ?? 'GET').toUpperCase()
    if (url.pathname === '/api/build') return new Response(JSON.stringify({ ok: true, build: { engine: null, engines: [], how: '', running: false, last: null, pdf: null } }), { headers: { 'content-type': 'application/json' } })
    meanwhile[url.pathname]?.()
    const reply = answers(method, url.pathname, url.searchParams, body, TICKET)
    if (method === 'POST') posted.push({ path: url.pathname, body: body!, status: reply?.status ?? 404 })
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

const address = (where: string, epic: string) =>
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(`http://127.0.0.1:7870/app?project=${encodeURIComponent(where)}&epic=${epic}`)
const q = () => new URLSearchParams({ epic: EPIC, project })
const tool = (name: string, args: Record<string, unknown>, at = { project, epic: EPIC }): string =>
  (answerAt('POST', '/mcp', new URLSearchParams(), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { ...at, ...args } } })!.body as { result: { content: { text: string }[] } }).result.content[0]!.text
const propose = (find: string, replace: string, extra: Record<string, unknown> = {}) => {
  const said = tool('propose_edit', { file: 'main.tex', find, replace, why: `Why ${find}`, ...extra })
  const id = /Filed as (\S+)\./.exec(said)?.[1]
  if (!id) throw new Error(said)
  return { id, token: /token: (\S+)/.exec(said)![1]! }
}
const list = () => (answerAt('GET', '/api/proposals', q(), null)!.body as unknown as { proposals: Proposal[] }).proposals
const elsewhere = (id: string, decision: 'accept' | 'reject') => answerAt('POST', '/api/proposal', q(), { id, decision, seen: seenNow(project, EPIC) }, TICKET)!

/** Every place the page has asked the editor to go to. */
let asked: string[] = []
let kept = 0
const Spied = (props: EditorProps) => {
  if (props.jump) asked.push(`${props.jump.nonce}`)
  /* And every time it was asked to keep what is in sight where it is: it has no layout here to be seen doing it. */
  useEffect(() => {
    const { control, key } = props.memory ?? {}
    const own = key === undefined ? undefined : control?.get(key)
    if (!own || !control || key === undefined) return
    control.set(key, { ...own, hold: () => { kept += 1; own.hold() } })
  }, [])
  return <SourceEditor {...props} />
}
const Stub = (_: PreviewProps) => <div data-testid="preview" />
const wait = (ms = 30) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })
/** Longer than a press is held off after rows moved up. */
const calm = () => wait(540)
const $ = (what: string, within: ParentNode = document) => within.querySelector<HTMLElement>(what)
const all = (what: string, within: ParentNode = document) => [...within.querySelectorAll<HTMLElement>(what)]
const rows = () => all('[data-change-row]').map((el) => el.getAttribute('data-change-row'))
const row = (id: string) => $(`[data-change-row="${id}"]`)!
const accept = (id: string) => $(`[data-change-accept="${id}"]`, row(id)) as HTMLButtonElement
const decline = (id: string) => $(`[data-change-decline="${id}"]`, row(id)) as HTMLButtonElement
const mine = (id: string) => $(`[data-change-mine="${id}"]`, row(id)) as HTMLButtonElement | null
const box = (id: string) => $(`[data-change-box="${id}"]`) as HTMLTextAreaElement | null
const click = (el: HTMLElement | null) => act(() => { el!.click() })
const words = (id: string, how: 'gone' | 'come') => all(`[data-change-diff] .cm-diff-${how}`, row(id)).map((el) => el.textContent)
const count = () => $('[data-changes-count]')!.textContent
const said = () => document.body.textContent ?? ''
const answered = () => posted.filter((one) => one.path === '/api/proposal')
const focused = () => document.activeElement?.getAttribute('data-change-row') ?? null
/** Something the server answers: how the page hears here, having no watch stream. */
const hear = async () => {
  press('jump', item('jump')!.getAttribute('aria-checked') !== 'true')
  await wait()
}
const open = async (n: number) => {
  const view = render(<App editor={Spied} preview={Stub} saveDelay={15} settle={5} />)
  await waitFor(() => expect($('.cm-content')?.textContent).toContain('First part'))
  press('pane', 'changes')
  await waitFor(() => expect(rows()).toHaveLength(n))
  await wait()
  return view
}
const view = () => EditorView.findFromDOM($('.cm-editor')!)!
/** What is in the editor, what is selected in it, and every jump it has made: what the list must leave alone. */
const still = () => ({ gone: [...new Set(asked)].join(), selection: view().state.selection.main.toJSON(), scroll: $('.cm-scroller')!.scrollTop })

describe('what is in it', () => {
  test('a suggestion: what leaves and what comes, the reason, who, the place, and its buttons with names', async () => {
    const one = propose('a tpyo in', 'a typo in', { agent: 'Agent X', why: 'A misspelling.' })
    await open(1)
    expect([words(one.id, 'gone'), words(one.id, 'come')]).toEqual([['tpyo'], ['typo']])
    expect($('del', row(one.id))!.getAttribute('aria-roledescription')).toBe('removed')
    expect($('ins', row(one.id))!.getAttribute('aria-roledescription')).toBe('added')
    const text = row(one.id).textContent!
    for (const word of ['main.tex', 'First part', 'line 4', 'A misspelling.', 'Agent X', 'Removed 1 word, added 1', 'A claim with ']) expect(text).toContain(word)
    expect(accept(one.id).getAttribute('aria-label')).toBe('Accept: A misspelling.')
    expect(decline(one.id).getAttribute('aria-label')).toBe('Decline: A misspelling.')
    expect($('[data-change-edit]', row(one.id))!.getAttribute('aria-label')).toBe('Edit: A misspelling.')
    expect($('[data-change-show]', row(one.id))!.getAttribute('aria-label')).toBe('Show in the source: A misspelling.')
    expect(row(one.id).getAttribute('aria-label')).toBe('Suggestion: main.tex, First part, line 4')
    expect($('[data-changes]')!.getAttribute('aria-label')).toBe('Changes')
    expect(count()).toBe('1 change')
    expect(options('pane').map((one) => one.label)).toEqual(['Source', 'Changes', 'PDF'])
    expect(posted.filter((one) => one.path !== '/mcp')).toEqual([])
  })

  test('the very words the source draws, for every kind of change', async () => {
    list()
    propose('The frist heading here.\n\\section{Second part}', 'The first heading\nhere.\n\\section{The second part}', { agent: 'a' })
    propose('a lsat word', 'a last, $x^2$, word', { agent: 'b' })
    write(SOURCE.replace('Another claim is made here.', 'Another bold claim made here.'))
    await open(3)
    for (const id of rows() as string[]) {
      const inSource = (how: string) => all(`.cm-content [data-sugg-${how}="${id}"]`).map((el) => el.textContent).join('|')
      expect(words(id, 'gone').join('|')).toBe(inSource('gone'))
      expect(words(id, 'come').join('|')).toBe(inSource('come'))
      expect((inSource('gone') + inSource('come')).length).toBeGreaterThan(0)
    }
  })

  test('changed in the files: what was there is read, deletions too, and it is cancelled and not declined', async () => {
    list()
    write(SOURCE.replace(' and no more', '').replace('Another claim', 'Another strong claim'))
    await open(2)
    const [gone, come] = rows() as string[]
    expect([words(gone!, 'gone'), words(gone!, 'come')]).toEqual([[' and no more'], []])
    expect(row(gone!).textContent).toContain('Removes only: 3 words')
    expect(row(come!).textContent).toContain('Adds only: 1 word')
    expect(row(gone!).textContent).toContain('changed on disk')
    expect(accept(gone!).textContent).toContain('Accept')
    expect(decline(gone!).textContent).toMatch(/Cancel/)
  })

  test('out of date, each way, with the reason in words, what it would have said, and no Accept', async () => {
    const changed = propose('Another claim is made here.', 'Another thing is made here.', { agent: 'a' })
    const twice = propose('a lsat word', 'a last word', { agent: 'b' })
    const gone = propose('The frist', 'The first', { agent: 'c' })
    const fine = propose('a tpyo in', 'a typo in', { agent: 'd' })
    forgetReview(project, EPIC)
    write(SOURCE.replace('claim is made here', 'claim is not so').replace('And a lsat word.', 'And a lsat word. Yes a lsat word.').replace('The frist heading here.', 'Nothing.'))
    await open(list().length)
    for (const [id, why] of [[changed.id, 'was changed since'], [twice.id, 'more than once'], [gone.id, 'not in the file any more']] as const) {
      expect($('[data-change-stale]', row(id))!.textContent).toContain(why)
      expect(accept(id).disabled).toBe(true)
      expect(decline(id).disabled).toBe(false)
      expect($('[data-change-edit]', row(id))).toBeNull()
    }
    expect([words(gone.id, 'gone'), words(gone.id, 'come')]).toEqual([['frist'], ['first']])
    expect($('[data-change-show]', row(gone.id))).toBeNull()
    expect($('[data-change-show]', row(changed.id))).not.toBeNull()
    expect(accept(fine.id).disabled).toBe(false)
    /* A press does nothing even where the button lets one through. */
    act(() => { accept(gone.id).dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    await wait()
    expect(answered()).toEqual([])
    click(decline(gone.id))
    click($('[data-change-decline-submit]', row(gone.id)))
    await waitFor(() => expect(rows()).not.toContain(gone.id))
    expect(answered().map((one) => [one.body.id, one.body.decision, one.status])).toEqual([[gone.id, 'reject', 200]])
    expect(outcomesFor(project, EPIC).find((o) => o.id === gone.id)!.state).toBe('rejected')
  })

  test('every version of one passage, of which the source draws one; each is accepted by its own button', async () => {
    /* The long one ties two that share no word with each other. */
    const a = propose('Another claim is made here', 'This statement is made here', { agent: 'a' })
    const b = propose('claim is made', 'point is made', { agent: 'b' })
    const c = propose('Another claim', 'One more claim', { agent: 'c' })
    await open(3)
    expect(all('.cm-content [data-sugg-tag]')).toHaveLength(1)
    expect(all('[data-change-card]')).toHaveLength(1)
    expect($('[data-change-versions]')!.textContent).toContain('3 versions of the same words.')
    expect([words(a.id, 'come'), words(b.id, 'come'), words(c.id, 'come')]).toEqual([['This statement'], ['point'], ['One more']])
    expect(decline(b.id).textContent).toContain('Decline all 3 versions')
    click(accept(b.id))
    await waitFor(() => expect(disk()).toContain('Another point is made here.'))
    expect(answered().map((one) => one.body.id)).toEqual([b.id])
    /* The one about the same words is set aside and kept as that; nothing else goes with it. */
    expect(outcomesFor(project, EPIC).find((o) => o.id === a.id)!.state).toBe('dropped')
    expect(list().map((p) => p.id)).toContain(c.id)
    await waitFor(() => expect(rows()).toEqual([c.id]))
  })

  test('a file that was deleted and one that is new, where the paper is kept in git', async () => {
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=a', ...args], { cwd: project, stdio: 'pipe' })
    write(SOURCE.replace('\\section{First', '\\input{extra}\n\\input{gone}\n\\section{First'))
    write('Words of the one that goes.\n', 'gone.tex')
    git('init', '-q')
    git('add', '-A')
    git('commit', '-q', '-m', 'x')
    rmSync(join(dirname(main()), 'gone.tex'))
    write('A wholly new file.\n', 'extra.tex')
    const { proposals } = { proposals: list() }
    const gone = proposals.find((p) => p.kind === 'deleted')!
    const fresh = proposals.find((p) => p.kind === 'new')!
    await open(proposals.length)
    expect(row(gone.id).textContent).toContain('deleted file')
    expect(accept(gone.id).textContent).toContain('Accept deletion')
    expect($('[data-change-show]', row(gone.id))).toBeNull()
    await waitFor(() => expect(words(fresh.id, 'come').join('')).toContain('A wholly new file.'))
    /* Deleting a file is asked for twice. */
    click(decline(fresh.id))
    expect(decline(fresh.id).textContent).toContain('Press again')
    expect(answered()).toEqual([])
    click(decline(gone.id))
    await waitFor(() => expect(readFileSync(join(dirname(main()), 'gone.tex'), 'utf8')).toBe('Words of the one that goes.\n'))
    await calm()
    click(decline(fresh.id))
    await wait()
    expect(decline(fresh.id).textContent).toContain('Press again')
    click(decline(fresh.id))
    await waitFor(() => expect(() => readFileSync(join(dirname(main()), 'extra.tex'))).toThrow())
  })

  test('nothing waiting says so; nor does not knowing say it, nor not being able to', async () => {
    await open(0)
    expect(count()).toBe('No change is waiting on this paper.')
    expect($('[data-changes-empty]')!.textContent).toContain('No change is waiting')
    cleanup()
    const store = join(paperState(project, EPIC), 'suggestions.json')
    mkdirSync(dirname(store), { recursive: true })
    writeFileSync(store, '{ half')
    restartProposals()
    await open(0)
    expect(count()).not.toContain('No change is waiting')
    expect($('[data-changes-unread]')!.textContent!.length).toBeGreaterThan(20)
    expect(readFileSync(store, 'utf8')).toBe('{ half')
  })

  test('before the server has answered it is not "none"', async () => {
    const answer = globalThis.fetch
    let go: () => void = () => {}
    const held = new Promise<void>((done) => { go = done })
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/api/changes')) await held
      return answer(input, init)
    }) as typeof fetch
    render(<App editor={SourceEditor} preview={Stub} saveDelay={15} settle={5} />)
    await waitFor(() => expect($('.cm-content')?.textContent).toContain('First part'))
    press('pane', 'changes')
    expect(count()).toContain('Still asking')
    act(() => go())
    await waitFor(() => expect(count()).toBe('No change is waiting on this paper.'))
  })

  test('everything that came from somewhere is text: no element is made of it, and nothing is a link', async () => {
    const evil = '<img src=x onerror="alert(1)"><a href="javascript:alert(1)">x</a>\u202eright to left'
    const one = propose('a tpyo in', `a typo ${evil} in`, { why: `${evil}\n[x](http://a.b)`, agent: evil })
    await open(1)
    const pane = $('[data-changes]')!
    expect(all('img, a, script, iframe, [onerror], [href], [src]', pane)).toEqual([])
    expect(pane.textContent).toContain('<img src=x onerror="alert(1)">')
    /* Text that turns what is beside it round is kept to itself. */
    expect($('[data-change-by]', row(one.id))!.closest('bdi')).not.toBeNull()
    expect($('[data-change-why] bdi', row(one.id))).not.toBeNull()
  })

  test('long text: what leaves and what comes is there whole, and of what stays the ends, and all of it at a press', async () => {
    const stays = 'word '.repeat(600).trim()
    const comes = 'fresh '.repeat(900).trim()
    write(SOURCE.replace('no more.', `no more. ${stays}`))
    const one = propose(`no more. ${stays}`, `no more ${comes}. ${stays}`)
    await open(1)
    expect(words(one.id, 'come').join('').length).toBeGreaterThanOrEqual(comes.length)
    const before = row(one.id).textContent!.length
    const unfold = $('[data-change-unfold]', row(one.id))!
    expect(unfold.textContent).toMatch(/\d+ unchanged characters/)
    click(unfold)
    expect(row(one.id).textContent!.length).toBeGreaterThan(before + 2000)
  })

  test('a move within a group says so at both its places', async () => {
    const run = 'Another claim is made here and goes on a while.'
    write(SOURCE.replace('Another claim is made here.', run))
    const a = propose(`${run}\nThe secnd`, 'The secnd', { group: 'move' })
    const b = propose('And a lsat word.', `And a lsat word.\n${run}`, { group: 'move' })
    await open(2)
    expect($('[data-change-moved]', row(a.id))!.textContent).toContain('moves from here')
    expect($('[data-change-moved]', row(b.id))!.textContent).toContain('moves to here')
  })
})

describe('a group of places far apart', () => {
  const six = () =>
    [['a tpyo in', 'a typo in'], ['The frist', 'The first'], ['Another claim', 'One more claim'], ['The secnd', 'The second'], ['The thrid', 'The third'], ['a lsat', 'a last']].map(([find, to], i) =>
      propose(find!, to!, { group: 'g', why: i === 0 ? 'Spelling, throughout' : `Place ${i + 1}` }),
    )

  test('is one change in six places, in reading order, each with its section and its own reason', async () => {
    const ids = six().map((one) => one.id)
    await open(6)
    expect(rows()).toEqual(ids)
    expect(count()).toBe('1 change in 6 places')
    expect(all('[data-change-card]')).toHaveLength(1)
    expect($('[data-change-group]')!.textContent).toContain('1 change in 6 places — Spelling, throughout')
    for (const [i, id] of ids.entries()) {
      expect(row(id).textContent).toContain(`place ${i + 1} of 6`)
      expect(row(id).textContent).toContain(['First', 'First', 'Second', 'Second', 'Third', 'Third'][i]! + ' part')
      if (i) expect(row(id).textContent).toContain(`Place ${i + 1}`)
      expect(accept(id).textContent).toContain('Accept all 6')
      expect(decline(id).textContent).toContain('Decline all 6')
    }
  })

  for (const at of [0, 3, 5]) {
    test(`Accept at place ${at + 1} takes all of it, once`, async () => {
      const ids = six().map((one) => one.id)
      await open(6)
      click(accept(ids[at]!))
      await waitFor(() => expect(rows()).toEqual([]))
      expect(answered().map((one) => [one.body.id, one.body.decision, one.status])).toEqual([[ids[at], 'accept', 200]])
      for (const now of ['a typo in', 'The first', 'One more claim', 'The second', 'The third', 'a last']) expect(disk()).toContain(now)
    })
    test(`Decline at place ${at + 1} declines all of it, with the reason`, async () => {
      const ids = six().map((one) => one.id)
      await open(6)
      click(decline(ids[at]!))
      const field = $(`[data-change-reason="${ids[at]}"]`) as HTMLInputElement
      expect(document.activeElement === field).toBe(true)
      fireEvent.change(field, { target: { value: 'Not now.' } })
      fireEvent.keyDown(field, { key: 'Enter' })
      await waitFor(() => expect(rows()).toEqual([]))
      expect(answered()).toHaveLength(1)
      expect(disk()).toBe(SOURCE)
      for (const id of ids) expect(outcomesFor(project, EPIC).find((o) => o.id === id)).toMatchObject({ state: 'rejected', declinedReason: 'Not now.' })
    })
  }

  test('one place out of date holds all of it back, and says so at every place', async () => {
    const ids = six().map((one) => one.id)
    write(SOURCE.replace('The thrid', 'Nothing'))
    await open(list().length)
    for (const id of ids) {
      expect(accept(id).disabled).toBe(true)
      expect($('[data-change-held]', row(id))!.textContent).toContain('None of its 6 places can be accepted: one is out of date')
    }
  })

  test('a place somebody else suggested other words for: the group is one card, and the words typed at that place are taken with it', async () => {
    const ids = six().map((one) => one.id)
    const other = propose('The thrid heading', 'The 3rd heading', { agent: 'other' })
    await open(7)
    expect(all('[data-change-card]')).toHaveLength(1)
    expect(rows().sort()).toEqual([...ids, other.id].sort())
    click($(`[data-change-edit="${ids[4]}"]`))
    fireEvent.change(box(ids[4]!)!, { target: { value: 'The very third' } })
    /* From another of its places. */
    click(mine(ids[0]!))
    await waitFor(() => expect(disk()).toContain('The very third heading here.'))
    expect(disk()).toContain('a typo in')
    expect(answered().at(-1)!.body).toMatchObject({ id: ids[0], replaces: { [ids[4]!]: 'The very third' } })
  })
})

describe('an answer is the same one as in the source', () => {
  test('it says the words it was given for, and words that changed are not answered', async () => {
    const one = propose('a tpyo in', 'a typo in')
    await open(1)
    /* Revised between what was drawn and the press. */
    tool('revise_edit', { id: one.id, token: one.token, replace: 'a TYPO in' })
    click(accept(one.id))
    await waitFor(() => expect(answered()).toHaveLength(1))
    expect(answered()[0]!.status).toBe(409)
    expect(disk()).toBe(SOURCE)
    await waitFor(() => expect(words(one.id, 'come')).toEqual(['TYPO']))
    expect(said()).toContain('That changed while it was on the screen')
    /* Nor at once after: a press that follows so soon was aimed at the words before. */
    click(accept(one.id))
    await wait()
    expect(answered()).toHaveLength(1)
    await wait(850)
    click(accept(one.id))
    await waitFor(() => expect(disk()).toContain('a TYPO in'))
  })

  test('a newcomer to a group is not accepted unseen', async () => {
    const a = propose('a tpyo in', 'a typo in', { group: 'g' })
    await open(1)
    propose('The frist', 'The first', { group: 'g' })
    click(accept(a.id))
    await waitFor(() => expect(answered()[0]?.status).toBe(409))
    expect(disk()).toBe(SOURCE)
    await waitFor(() => expect(rows()).toHaveLength(2))
  })

  test('the file is saved first, and what is typed in it is not lost', async () => {
    const one = propose('a tpyo in', 'a typo in')
    await open(1)
    act(() => view().dispatch({ changes: { from: SOURCE.indexOf('And a lsat'), insert: 'Typed. ' } }))
    click(accept(one.id))
    await waitFor(() => expect(disk()).toBe(SOURCE.replace('And a', 'Typed. And a').replace('tpyo', 'typo')))
    await waitFor(() => expect(view().state.doc.toString()).toBe(disk()))
  })

  test('one it leaves out of date is kept, listed with why, and said on the line', async () => {
    const taken = propose('claim is made', 'claims are made', { agent: 'a' })
    const beside = propose('Another claim', 'One more claim', { agent: 'b' })
    await open(2)
    click(accept(taken.id))
    await waitFor(() => expect(disk()).toContain('Another claims are made here.'))
    await waitFor(() => expect(rows()).toEqual([beside.id]))
    await waitFor(() => expect($('[data-change-stale]', row(beside.id))?.textContent).toContain('was changed since'))
    expect(accept(beside.id).disabled).toBe(true)
    await wait(60)
    expect(said()).toContain('One other suggestion')
    expect(said()).toContain('is out of date')
  })

  test('cancelling a change in the files puts the old text back as one step of undo, and answers nothing else', async () => {
    list()
    write(SOURCE.replace('Another claim', 'Another strong claim'))
    await open(1)
    click(decline(rows()[0]!))
    await waitFor(() => expect(disk()).toBe(SOURCE))
    await waitFor(() => expect(rows()).toEqual([]))
  })

  test('cancelling a group in the files cancels all of it, also where somebody suggested other words for one of its places', async () => {
    list()
    write(SOURCE.replace('Another claim', 'Another strong claim').replace('A claim with', 'One claim with'))
    propose('Another strong claim', 'Another weak claim', { agent: 'b' })
    await open(3)
    const own = list().filter((p) => p.kind === 'disk')
    expect(own.map((p) => p.group === own[0]!.group && p.group !== undefined)).toEqual([true, true])
    const free = own.find((p) => !p.alt)!
    expect(decline(free.id).textContent).toContain('Cancel all 2')
    click(decline(free.id))
    await waitFor(() => expect(disk()).toBe(SOURCE))
  })

  test('accepting a change in the files moves the baseline and writes nothing', async () => {
    list()
    const text = SOURCE.replace('Another claim', 'Another strong claim')
    write(text)
    await open(1)
    click(accept(rows()[0]!))
    await waitFor(() => expect(rows()).toEqual([]))
    expect(disk()).toBe(text)
    expect(list()).toEqual([])
  })

  test('two presses are one answer', async () => {
    const one = propose('a tpyo in', 'a typo in')
    propose('The frist', 'The first', { agent: 'b' })
    await open(2)
    const button = accept(one.id)
    act(() => { button.click(); button.click() })
    await waitFor(() => expect(rows()).toHaveLength(1))
    /* The next row is where the one before it was: a press meant for that one answers nothing. */
    click(accept(rows()[0]!))
    await wait()
    expect(answered()).toHaveLength(1)
    await calm()
    click(accept(rows()[0]!))
    await waitFor(() => expect(answered()).toHaveLength(2))
  })

  test('one the paper would not compile with takes a second press, here as there', async () => {
    const at = desk()
    const was = { project, EPIC }
    try {
      project = at.project
      address(at.project, at.epic)
      checksOn({ settle: 5 })
      const bad = propose('\\section{Design of the study}', '\\section{Design of the')
      const fine = propose('said plainly', 'said clearly', { agent: 'b' })
      await until(() => list().every((p) => p.check && p.check.state !== 'checking' && p.check.state !== 'later'))
      render(<App editor={SourceEditor} preview={Stub} saveDelay={15} settle={5} />)
      await waitFor(() => expect($('.cm-content')).not.toBeNull())
      press('pane', 'changes')
      await waitFor(() => expect(rows()).toHaveLength(2))
      expect($('[data-change-check]', row(bad.id))!.textContent).toContain('would not with this change')
      expect($('[data-change-check]', row(fine.id))!.textContent).toBe('Compiles.')
      expect(accept(bad.id).textContent).toContain('(would not compile)')
      const before = at.disk()
      click(accept(bad.id))
      await waitFor(() => expect(accept(bad.id).textContent).toContain('anyway'))
      expect(answered()).toEqual([])
      expect(said()).toContain('Not accepted yet.')
      click(accept(bad.id))
      await wait()
      /* The same press. */
      expect(answered()).toEqual([])
      expect(at.disk()).toBe(before)
      await wait(850)
      click(accept(bad.id))
      await waitFor(() => expect(at.disk()).not.toBe(before))
      expect(answered().at(-1)!.body).toMatchObject({ id: bad.id, anyway: true })
    } finally {
      cleanup()
      project = was.project
      await at.close()
    }
  }, 20_000)

  test('while a merge is going on nothing is answered, and it says why', async () => {
    const one = propose('a tpyo in', 'a typo in')
    const real = answers
    answers = ((...args: Parameters<typeof answerAt>) => {
      const reply = real(...args)
      if (reply?.body && typeof reply.body === 'object' && 'proposals' in reply.body) return { ...reply, body: { ...reply.body, readOnly: 'Git is in the middle of a merge — finish it to review here.' } }
      return reply
    }) as typeof answerAt
    await open(1)
    expect($('[data-changes-readonly]')!.textContent).toContain('Git is in the middle of a merge')
    expect(row(one.id)).not.toBeNull()
  })
})

describe('the author’s own words', () => {
  test('typed here they are accepted here, beside Accept as suggested, and never without being shown', async () => {
    const one = propose('a tpyo in', 'a typo in')
    await open(1)
    expect(mine(one.id)).toBeNull()
    click($(`[data-change-edit="${one.id}"]`))
    expect(document.activeElement === box(one.id)).toBe(true)
    expect(box(one.id)!.value).toBe('a typo in')
    fireEvent.change(box(one.id)!, { target: { value: 'a misprint in' } })
    expect(accept(one.id).textContent).toContain('Accept as suggested')
    expect(mine(one.id)).not.toBeNull()
    fireEvent.keyDown(box(one.id)!, { key: 'Escape' })
    expect(box(one.id)).toBeNull()
    expect(focused()).toBe(one.id)
    expect($('[data-change-own]', row(one.id))!.textContent).toContain('misprint')
    expect(answered()).toEqual([])
    click(mine(one.id))
    await waitFor(() => expect(disk()).toBe(SOURCE.replace('tpyo', 'misprint')))
    expect(answered()[0]!.body).toMatchObject({ replaces: { [one.id]: 'a misprint in' } })
  })

  test('Accept as suggested takes the agent’s', async () => {
    const one = propose('a tpyo in', 'a typo in')
    await open(1)
    click($(`[data-change-edit="${one.id}"]`))
    fireEvent.change(box(one.id)!, { target: { value: 'a misprint in' } })
    click(accept(one.id))
    await waitFor(() => expect(disk()).toBe(SOURCE.replace('tpyo', 'typo')))
    expect(answered()[0]!.body.replaces).toBeUndefined()
  })

  test('are one draft with the source: shown there, typed on there, and here again', async () => {
    const one = propose('a tpyo in', 'a typo in')
    await open(1)
    click($(`[data-change-edit="${one.id}"]`))
    fireEvent.change(box(one.id)!, { target: { value: 'a misprint in' } })
    press('pane', 'source')
    await waitFor(() => expect(($(`[data-sugg-edit="${one.id}"]`) as HTMLTextAreaElement | null)?.value).toBe('a misprint in'))
    const there = $(`[data-sugg-edit="${one.id}"]`) as HTMLTextAreaElement
    act(() => {
      there.value = 'a slip in'
      there.dispatchEvent(new Event('input', { bubbles: true }))
    })
    press('pane', 'changes')
    await waitFor(() => expect($('[data-change-own]', row(one.id))?.textContent).toContain('slip'))
    click($(`[data-change-edit="${one.id}"]`))
    expect(box(one.id)!.value).toBe('a slip in')
    /* One box at a time. */
    await wait()
    expect($(`[data-sugg-edit="${one.id}"]`)).toBeNull()
    fireEvent.keyDown(box(one.id)!, { key: 'Enter', metaKey: true })
    await waitFor(() => expect(disk()).toBe(SOURCE.replace('tpyo', 'slip')))
  })

  test('a refused answer keeps them, and so does accepting another version of the passage that leaves this one waiting', async () => {
    propose('Another claim is made here', 'This statement is made here', { agent: 'a' })
    const b = propose('claim is made', 'point is made', { agent: 'b' })
    const c = propose('Another', 'One more', { agent: 'c' })
    await open(3)
    expect(all('[data-change-card]')).toHaveLength(1)
    click($(`[data-change-edit="${c.id}"]`))
    fireEvent.change(box(c.id)!, { target: { value: 'Some other' } })
    click(accept(b.id))
    await waitFor(() => expect(rows()).toEqual([c.id]))
    expect(box(c.id)!.value).toBe('Some other')
    await calm()
    tool('revise_edit', { id: c.id, token: c.token, replace: 'One further', deletes: true })
    click(mine(c.id))
    await waitFor(() => expect(answered().at(-1)!.status).toBe(409))
    await waitFor(() => expect(words(c.id, 'come')).toContain('One further'))
    expect(box(c.id)!.value).toBe('Some other')
    await wait(850)
    click(mine(c.id))
    await waitFor(() => expect(disk()).toContain('Some other point is made here.'))
  })
})

describe('the source is left alone', () => {
  const many = () => [['a tpyo in', 'a typo in'], ['Another claim', 'One more claim'], ['a lsat', 'a last']].map(([find, to]) => propose(find!, to!, { agent: find }))

  test('by opening the list, by accepting, declining and editing in it, and by what arrives while it is open', async () => {
    const [a, b] = many()
    const was = await open(3).then(still)
    const pos = was.selection
    click($(`[data-change-edit="${b!.id}"]`))
    fireEvent.keyDown(box(b!.id)!, { key: 'Escape' })
    click(accept(a!.id))
    await waitFor(() => expect(disk()).toContain('a typo in'))
    await waitFor(() => expect(view().state.doc.toString()).toContain('a typo in'))
    await calm()
    click(decline(b!.id))
    click($('[data-change-decline-submit]', row(b!.id)))
    await waitFor(() => expect(rows()).toHaveLength(1))
    propose('The frist', 'The first', { agent: 'late' })
    await hear()
    await waitFor(() => expect(rows()).toHaveLength(2))
    write(disk().replace('The secnd', 'The second'))
    await hear()
    await wait(60)
    expect(still()).toEqual({ ...was, selection: pos })
    expect(pane()).toBe('changes')
    expect(document.activeElement === null || !$('.cm-editor')!.contains(document.activeElement)).toBe(true)
  })

  test('also when the person turns to the source before what they accepted has landed', async () => {
    const [a] = many()
    const was = await open(3).then(still)
    click(accept(a!.id))
    press('pane', 'source')
    await waitFor(() => expect(view().state.doc.toString()).toContain('a typo in'))
    await wait(60)
    expect(still()).toEqual(was)
  })

  /* 2.26.2: kept still whichever tab is in front — nothing moves the view unasked; still not under typing, or while a place asked for is gone to. */
  test('what is in sight of it is kept where it is, through an answer and an arrival; not while it is typed in or being shown a place', async () => {
    const [a, b, c] = many()
    await open(3)
    await wait(60)
    kept = 0
    click(accept(a!.id))
    await waitFor(() => expect(view().state.doc.toString()).toContain('a typo in'))
    expect(kept).toBeGreaterThan(0)
    await wait(60)
    kept = 0
    propose('The frist', 'The first', { agent: 'late' })
    await hear()
    await waitFor(() => expect(rows()).toHaveLength(3))
    await wait(60)
    expect(kept).toBeGreaterThan(0)
    /* Typed in. (Going into the editor redraws its tags, and what is in sight is kept through that: it is not typing.) */
    act(() => view().focus())
    await wait(30)
    kept = 0
    act(() => view().dispatch({ changes: { from: SOURCE.indexOf('\\end{document}') - 1, insert: ' Typed.' } }))
    await wait(60)
    expect(kept).toBe(0)
    /* Being shown a place, and in front. */
    act(() => view().contentDOM.blur())
    click($(`[data-change-show="${b!.id}"]`))
    await waitFor(() => expect(pane()).toBe('source'))
    await wait(60)
    kept = 0
    click($(`.cm-content [data-sugg-tag="${c!.id}"] [data-sugg-answer="accept"]`))
    await waitFor(() => expect(disk()).toContain('a last'))
    await wait(60)
    expect(kept).toBe(0)
  })

  /* 2.26.2: it was held only while the list was in front; with the source in front the view was taken to what arrived instead. */
  test('and with the source in front too: what arrives is drawn and what is in sight is kept where it is', async () => {
    many()
    await open(3)
    press('pane', 'source')
    await wait(60)
    kept = 0
    asked = []
    propose('The frist', 'The first', { agent: 'late' })
    await hear()
    await waitFor(() => expect(all('.cm-content [data-sugg-tag]')).toHaveLength(4))
    await wait(60)
    expect(kept).toBeGreaterThan(0)
    expect([...new Set(asked)]).toEqual([])
  })

  /* 2.26.1: declines piled up over the source until they hid it. Nothing is drawn there any more. */
  test('what is declined is drawn nowhere over the source, in the list or out of it; the history is under Declined, folded, newest first', async () => {
    const [a, b] = many()
    /* Declined before the page opened: what used to be listed over the source. */
    elsewhere(a!.id, 'reject')
    await open(2)
    const history = () => all('[data-declined-item]').map((el) => el.getAttribute('data-declined-item'))
    expect(history()).toEqual([])
    expect($('[data-declined]')).toBeNull()
    const was = still()
    click(decline(b!.id))
    click($('[data-change-decline-submit]', row(b!.id)))
    await waitFor(() => expect(rows()).toHaveLength(1))
    await wait(60)
    /* The source beside the list did not move. */
    expect(still()).toEqual(was)
    expect(history()).toEqual([])
    press('pane', 'source')
    await wait(60)
    expect(history()).toEqual([])
    expect($('[data-declined]')).toBeNull()
    press('pane', 'changes')
    await waitFor(() => expect($('[data-changes-filter="declined"]')).not.toBeNull())
    expect($('[data-changes-filter="declined"]')!.textContent).toBe('Declined 2')
    click($('[data-changes-filter="declined"]'))
    await waitFor(() => expect(history()).toEqual([b!.id, a!.id]))
    expect(rows()).toEqual([])
    expect(all('[data-declined-item] details').every((el) => !(el as HTMLDetailsElement).open)).toBe(true)
    /* And kept across a restart. */
    restartProposals()
    await hear()
    expect(history()).toEqual([b!.id, a!.id])
    click($('[data-changes-filter="all"]'))
    await waitFor(() => expect(rows()).toHaveLength(1))
  })

  test('Decline: one line at the foot with Undo, for a few seconds; Undo puts it back where it was', async () => {
    const [, b] = many()
    await open(3)
    click(decline(b!.id))
    click($('[data-change-decline-submit]', row(b!.id)))
    await waitFor(() => expect(rows()).toHaveLength(2))
    const line = $('[data-decline-undo]')!
    expect(line.getAttribute('data-decline-undo')).toBe(b!.id)
    expect(line.textContent).toContain('Declined main.tex: “Another claim” → “One more claim”.')
    /* At the foot, under the panes, not over the source. */
    expect(line.parentElement!.lastElementChild).toBe(line)
    click($('[data-decline-undo-press]'))
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect($('[data-decline-undo]')).toBeNull()
    expect(posted.filter((one) => one.path === '/api/review').map((one) => one.body)).toEqual([{ action: 'undecline', ids: [b!.id] }])
    expect(outcomesFor(project, EPIC).filter((o) => o.state === 'rejected')).toEqual([])
  })

  test('the Undo line goes by itself', async () => {
    const [, b] = many()
    await open(3)
    click(decline(b!.id))
    click($('[data-change-decline-submit]', row(b!.id)))
    await waitFor(() => expect($('[data-decline-undo]')).not.toBeNull())
    await wait(4_700)
    expect($('[data-decline-undo]')).toBeNull()
  }, 10_000)

  test('declined in another window: it leaves this one too, with no line, no card and no Undo here', async () => {
    const [a] = many()
    await open(3)
    elsewhere(a!.id, 'reject')
    await hear()
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect($('[data-decline-undo]')).toBeNull()
    expect($('[data-declined]')).toBeNull()
    /* Undone there: back here as well. */
    answerAt('POST', '/api/review', q(), { action: 'undecline', ids: [a!.id] }, TICKET)
    await hear()
    await waitFor(() => expect(rows()).toHaveLength(3))
  })

  test('Show goes there, and to the version that was pressed', async () => {
    many()
    const other = propose('And a lsat', 'And the last', { agent: 'zz' })
    await open(4)
    click($(`[data-change-show="${other.id}"]`))
    await waitFor(() => expect(pane()).toBe('source'))
    await waitFor(() => expect(view().state.selection.main.from).toBeGreaterThanOrEqual(SOURCE.indexOf('And a lsat')))
    expect($(`.cm-content [data-sugg-tag="${other.id}"]`)).not.toBeNull()
    expect(answered()).toEqual([])
    /* And back: where it was. */
    press('pane', 'changes')
    await waitFor(() => expect(row(other.id).getAttribute('aria-current')).toBe('true'))
  })
})

describe('the focus and the keys', () => {
  const three = () => [['a tpyo in', 'a typo in'], ['Another claim', 'One more claim'], ['a lsat', 'a last']].map(([find, to]) => propose(find!, to!, { agent: find }).id)
  const key = (el: Element, over: Record<string, unknown>) => act(() => { fireEvent.keyDown(el, over) })

  test('one row is in the tab order with its buttons, and the arrows go to the others', async () => {
    const ids = three()
    await open(3)
    const tabbed = () => all('[data-changes-scroller] [tabindex="0"]').map((el) => el.closest('[data-change-row]')!.getAttribute('data-change-row'))
    expect(new Set(tabbed())).toEqual(new Set([ids[0]!]))
    act(() => row(ids[0]!).focus())
    key(row(ids[0]!), { key: 'ArrowDown' })
    expect(focused()).toBe(ids[1]!)
    expect(row(ids[1]!).getAttribute('aria-current')).toBe('true')
    expect(new Set(tabbed())).toEqual(new Set([ids[1]!]))
    key(row(ids[1]!), { key: 'End' })
    expect(focused()).toBe(ids[2]!)
    key(row(ids[2]!), { key: 'ArrowDown' })
    expect(focused()).toBe(ids[2]!)
    key(row(ids[2]!), { key: 'Home' })
    expect(focused()).toBe(ids[0]!)
    key(row(ids[0]!), { key: 'ArrowUp' })
    expect(focused()).toBe(ids[0]!)
    expect(answered()).toEqual([])
  })

  test('arrows and Home in a field are the field’s', async () => {
    const ids = three()
    await open(3)
    click(decline(ids[0]!))
    const field = $('[data-change-reason]')!
    key(field, { key: 'ArrowDown' })
    key(field, { key: 'Home' })
    expect(document.activeElement === field).toBe(true)
    key(field, { key: 'Escape' })
    expect($('[data-change-reason]')).toBeNull()
    expect(focused()).toBe(ids[0]!)
    expect(answered()).toEqual([])
  })

  test('after an answer the next row has it, and not its button; after the last the one before; after all the words that say so', async () => {
    const ids = three()
    await open(3)
    act(() => accept(ids[1]!).focus())
    click(accept(ids[1]!))
    await waitFor(() => expect(focused()).toBe(ids[2]!))
    /* Held down, Enter answers nothing more. */
    key(document.activeElement!, { key: 'Enter' })
    key(document.activeElement!, { key: ' ' })
    await calm()
    expect(answered()).toHaveLength(1)
    act(() => decline(ids[2]!).focus())
    click(decline(ids[2]!))
    fireEvent.keyDown($('[data-change-reason]')!, { key: 'Enter' })
    await waitFor(() => expect(focused()).toBe(ids[0]!))
    await calm()
    click(accept(ids[0]!))
    await waitFor(() => expect(document.activeElement === $('[data-changes-empty]')).toBe(true))
    expect(count()).toBe('No change is waiting on this paper.')
  })

  test('the page’s own keys answer the row, and nothing when there is none', async () => {
    const ids = three()
    await open(3)
    act(() => { (document.activeElement as HTMLElement | null)?.blur() })
    key(document.body, { code: 'Enter', key: 'Enter', altKey: true })
    await wait()
    expect(answered()).toEqual([])
    expect(said()).toContain('Choose a change in the list first.')
    key(document.body, { code: 'BracketRight', altKey: true })
    expect(focused()).toBe(ids[0]!)
    key(row(ids[0]!), { code: 'BracketRight', altKey: true })
    expect(focused()).toBe(ids[1]!)
    key(row(ids[1]!), { code: 'KeyE', altKey: true })
    expect(box(ids[1]!)).not.toBeNull()
    key(box(ids[1]!)!, { key: 'Escape' })
    key(row(ids[1]!), { code: 'Enter', key: 'Enter', altKey: true, repeat: true })
    await wait()
    expect(answered()).toEqual([])
    key(row(ids[1]!), { code: 'Enter', key: 'Enter', altKey: true })
    await waitFor(() => expect(disk()).toContain('One more claim'))
    expect(answered().map((one) => one.body.id)).toEqual([ids[1]!])
    expect(pane()).toBe('changes')
    await waitFor(() => expect(focused()).toBe(ids[2]!))
    await wait(850)
    key(row(ids[2]!), { code: 'Enter', key: 'Enter', altKey: true, shiftKey: true })
    await waitFor(() => expect(answered().map((one) => one.body.decision)).toEqual(['accept', 'reject']))
    expect(answered()[1]!.body.id).toBe(ids[2]!)
  })

  test('the header’s Accept is of the row, whatever the caret in the source is in', async () => {
    const ids = three()
    await open(3)
    act(() => view().dispatch({ selection: { anchor: SOURCE.indexOf('tpyo') + 1 } }))
    await wait()
    act(() => row(ids[2]!).focus())
    await waitFor(() => expect(item('sg-next')!.textContent).toContain('3 of 3'))
    press('sg-accept')
    await waitFor(() => expect(answered().map((one) => one.body.id)).toEqual([ids[2]!]))
  })

  test('Escape in the reason or the box closes it and leaves the list open', async () => {
    const ids = three()
    await open(3)
    click(decline(ids[0]!))
    fireEvent.change($('[data-change-reason]')!, { target: { value: 'half' } })
    key($('[data-change-reason]')!, { key: 'Escape' })
    expect(pane()).toBe('changes')
    expect(rows()).toHaveLength(3)
  })
})

describe('while it is open', () => {
  test('a change that arrives is put in its place, and neither the focus nor a reason being written is lost', async () => {
    const a = propose('a tpyo in', 'a typo in', { agent: 'a' })
    const c = propose('a lsat', 'a last', { agent: 'c' })
    await open(2)
    click(decline(c.id))
    const field = $('[data-change-reason]') as HTMLInputElement
    fireEvent.change(field, { target: { value: 'half a rea' } })
    act(() => field.focus())
    const b = propose('Another claim', 'One more claim', { agent: 'b' })
    write(SOURCE.replace('The frist', 'The first'))
    await hear()
    await waitFor(() => expect(rows()).toHaveLength(4))
    expect([rows()[0], rows()[2], rows()[3]]).toEqual([a.id, b.id, c.id])
    expect(document.activeElement === field).toBe(true)
    expect(($('[data-change-reason]') as HTMLInputElement).value).toBe('half a rea')
    /* And with another tab in front for a while. */
    press('pane', 'source')
    press('pane', 'changes')
    await waitFor(() => expect(($('[data-change-reason]') as HTMLInputElement | null)?.value).toBe('half a rea'))
  })

  test('a version of what is being edited arrives and ties it to another: the box, its words and its focus stay', async () => {
    const c = propose('claim is made', 'point is made', { agent: 'c' })
    /* Versions are in the order they were filed. */
    await wait(5)
    const b = propose('Another', 'One more', { agent: 'b' })
    await open(2)
    expect(all('[data-change-card]')).toHaveLength(2)
    click($(`[data-change-edit="${b.id}"]`))
    const area = box(b.id)!
    fireEvent.change(area, { target: { value: 'Mine' } })
    propose('Another claim is made here', 'This statement is made here', { agent: 'd' })
    await hear()
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(all('[data-change-card]')).toHaveLength(1)
    expect(rows()[0]).toBe(c.id)
    expect(box(b.id) === area).toBe(true)
    expect(document.activeElement === area).toBe(true)
    expect(area.value).toBe('Mine')
  })

  test('an answer given elsewhere takes the row away, and hands the focus on', async () => {
    const a = propose('a tpyo in', 'a typo in', { agent: 'a' })
    const b = propose('Another claim', 'One more claim', { agent: 'b' })
    await open(2)
    act(() => accept(a.id).focus())
    expect(elsewhere(a.id, 'accept').status).toBe(200)
    await hear()
    await waitFor(() => expect(rows()).toEqual([b.id]))
    expect(focused()).toBe(b.id)
    expect(answered()).toEqual([])
  })

  test('it comes back to where it was scrolled', async () => {
    propose('a tpyo in', 'a typo in')
    await open(1)
    const scroller = $('[data-changes-scroller]')!
    act(() => {
      scroller.scrollTop = 120
      scroller.dispatchEvent(new Event('scroll'))
    })
    press('pane', 'source')
    await wait()
    expect($('[data-changes-scroller]')).toBeNull()
    press('pane', 'changes')
    await wait()
    expect($('[data-changes-scroller]')!.scrollTop).toBe(120)
  })

  test('one that was answered elsewhere, pressed before it was heard of, says so and answers nothing', async () => {
    const a = propose('a tpyo in', 'a typo in', { agent: 'a' })
    await open(1)
    elsewhere(a.id, 'reject')
    click(accept(a.id))
    await waitFor(() => expect(answered().map((one) => one.status)).toEqual([404]))
    expect(disk()).toBe(SOURCE)
    await waitFor(() => expect(rows()).toEqual([]))
  })

  test('the focus somewhere else is left there', async () => {
    const a = propose('a tpyo in', 'a typo in', { agent: 'a' })
    propose('Another claim', 'One more claim', { agent: 'b' })
    await open(2)
    act(() => row(a.id).focus())
    const out = document.createElement('button')
    document.body.append(out)
    act(() => out.focus())
    elsewhere(a.id, 'accept')
    await hear()
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(focused()).toBeNull()
    out.remove()
  })

  test('two windows on one paper: both list the same, and an answer in one is not given again in the other', async () => {
    const a = propose('a tpyo in', 'a typo in', { agent: 'a' })
    const b = propose('Another claim', 'One more claim', { agent: 'b' })
    const one = render(<App editor={SourceEditor} preview={Stub} saveDelay={15} settle={5} />)
    const two = render(<App editor={SourceEditor} preview={Stub} saveDelay={15} settle={5} />)
    const inside = (view: typeof one, what: string) => view.container.querySelector<HTMLElement>(what)
    for (const view of [one, two]) {
      await waitFor(() => expect(inside(view, '[data-header-fallback] button')).not.toBeNull())
      fireEvent.click(inside(view, '[data-header-fallback] button')!)
      fireEvent.click(inside(view, '[data-item="pane"][data-option="changes"]')!)
      await waitFor(() => expect(view.container.querySelectorAll('[data-change-row]')).toHaveLength(2))
    }
    await wait()
    click(inside(one, `[data-change-accept="${a.id}"]`))
    await waitFor(() => expect(disk()).toContain('a typo in'))
    /* The other window has not heard. Its press is refused and it is shown what is left. */
    click(inside(two, `[data-change-accept="${a.id}"]`))
    await waitFor(() => expect(answered().map((x) => x.status)).toEqual([200, 404]))
    await waitFor(() => expect(two.container.querySelectorAll('[data-change-row]')).toHaveLength(1))
    expect(disk()).toBe(SOURCE.replace('tpyo', 'typo'))
    await calm()
    click(inside(two, `[data-change-accept="${b.id}"]`))
    await waitFor(() => expect(disk()).toBe(SOURCE.replace('tpyo', 'typo').replace('Another claim', 'One more claim')))
  })

  test('a server that began again has the same list, and it is answered as before', async () => {
    const a = propose('a tpyo in', 'a typo in', { agent: 'a' })
    propose('Another claim', 'One more claim', { agent: 'b' })
    write(SOURCE.replace('The thrid', 'Nothing'))
    await open(list().length)
    const before = rows()
    restartProposals()
    await hear()
    await wait(60)
    expect(rows()).toEqual(before)
    click(accept(a.id))
    await waitFor(() => expect(disk()).toContain('a typo in'))
  })

  test('the page opened again is on the list again, and an older Paper reads that as the source', async () => {
    propose('a tpyo in', 'a typo in')
    await open(1)
    await waitFor(() => expect(JSON.stringify(Object.values(window.sessionStorage))).toContain('changes'))
    cleanup()
    render(<App editor={SourceEditor} preview={Stub} saveDelay={15} settle={5} />)
    await waitFor(() => expect(pane()).toBe('changes'))
    await waitFor(() => expect(rows()).toHaveLength(1))
  })
})

describe('many', () => {
  const filler = (n: number) => `Sentence number ${n} has a wrod in it that is wrong.`
  test('hundreds are all listed, a few at a time, and one far down can be gone to at once', async () => {
    const n = 300
    write(`\\documentclass{article}\n\\begin{document}\n\\section{First part}\n${Array.from({ length: n }, (_, i) => filler(i)).join('\n\n')}\n\\end{document}\n`)
    const store: Proposal[] = []
    const real = answers
    const text = disk()
    const hash = (answerAt('GET', '/api/source', new URLSearchParams({ epic: EPIC, project, file: 'main.tex' }), null)!.body as { hash: string }).hash
    for (let i = 0; i < n; i++) {
      const find = filler(i)
      const from = Buffer.from(text.slice(0, text.indexOf(`${find}\n`))).length
      store.push({ id: `m${i}`, file: 'main.tex', from: from + find.indexOf('wrod'), to: from + find.indexOf('wrod') + 4, text: 'word', was_text: 'wrod', was: hash, why: `Why ${i}`, by: 'agent', at: i, asked: { find, replace: find.replace('wrod', 'word') } })
    }
    answers = ((...args: Parameters<typeof answerAt>) => {
      const reply = real(...args)
      if (args[0] === 'GET' && reply?.body && typeof reply.body === 'object' && 'proposals' in reply.body) return { ...reply, body: { ...reply.body, proposals: store } }
      return reply
    }) as typeof answerAt
    render(<App editor={SourceEditor} preview={Stub} saveDelay={15} settle={5} />)
    await waitFor(() => expect($('.cm-content')?.textContent).toContain('First part'))
    await wait(50)
    const started = performance.now()
    press('pane', 'changes')
    const first = performance.now() - started
    expect(rows().length).toBeGreaterThan(0)
    expect(rows().length).toBeLessThan(n)
    /* A key goes to a row that is not drawn yet. */
    act(() => row(rows()[0]!).focus())
    act(() => { fireEvent.keyDown(document.activeElement!, { key: 'End' }) })
    await waitFor(() => expect(focused()).toBe(`m${n - 1}`))
    await waitFor(() => expect(rows()).toHaveLength(n), { timeout: 8000 })
    expect(rows()).toEqual(store.map((p) => p.id))
    expect(count()).toBe(`${n} changes`)
    expect(first).toBeLessThan(3000)
  }, 30_000)
})

describe('which are listed', () => {
  test('the kinds, with how many of each; a card is kept whole; and the last of a kind answered says so', async () => {
    list()
    const a = propose('a tpyo in', 'a typo in', { agent: 'a' })
    propose('The frist heading here.', 'The first heading here.', { agent: 'b' })
    write(SOURCE.replace('Another claim', 'Another strong claim').replace('The frist heading here.', 'Nothing.'))
    await open(list().length)
    const label = (name: string) => $(`[data-changes-filter="${name}"]`)?.textContent
    const total = rows().length
    expect(label('all')).toBe(`All ${$('[data-changes-count]')!.textContent!.match(/\d+/)![0]}`)
    expect(label('staged')).toBe('Suggested 1')
    expect(label('stale')).toBe('Out of date 1')
    click($('[data-changes-filter="staged"]'))
    expect(rows()).toEqual([a.id])
    expect($('[data-changes-filter="staged"]')!.getAttribute('aria-pressed')).toBe('true')
    click(accept(a.id))
    await waitFor(() => expect(count()).toBe('None of these is left.'))
    expect(document.activeElement === $('[data-changes-empty]')).toBe(true)
    click($('[data-changes-filter="all"]'))
    expect(rows().length).toBe(total - 1)
  })
})
