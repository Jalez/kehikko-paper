import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { TICKET, answerAt as answer } from '../doors.ts'
import { paperState } from '../machine.ts'
import { forgetAllProposals, outcomesFor, pendingFor, restartProposals, storeTrouble } from '../proposals.ts'
import { forgetReview } from '../review.ts'
import { footerItems } from '../src/footer.ts'
import { headerOf } from '../src/header.ts'
import { seenNow } from './seen-now.ts'

/**
 * What an agent suggested and nobody has answered is never written over by a
 * program that could not read it (#90, step 0).
 *
 * The file was read with a `null` for "there is none" and for "it cannot be
 * read" alike, and the next save wrote a file of what little was known over
 * whatever was there: half a file, or one a newer Paper wrote.
 */

const SOURCE = '\\begin{document}\nThe first sentence is about farms.\n\nThe second sentence is about mills.\n\\end{document}\n'

let root = ''
let project = ''
let main = ''
let store = ''
const epic = 'a-paper'

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kehikko-paper-kept-')))
  project = join(root, 'work')
  const paper = join(project, '.kehikot', 'paper', epic)
  mkdirSync(paper, { recursive: true })
  main = join(paper, 'main.tex')
  writeFileSync(main, SOURCE)
  forgetAllProposals()
  store = join(paperState(project, epic), 'suggestions.json')
})

afterEach(() => {
  if (existsSync(store)) chmodSync(store, 0o600)
  rmSync(dirname(store), { recursive: true, force: true })
  forgetAllProposals()
  forgetReview(project, epic)
  rmSync(root, { recursive: true, force: true })
})

function tool(name: string, args: Record<string, unknown>): string {
  const reply = answer('POST', '/mcp', new URLSearchParams(), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project, epic, ...args } } })
  return (reply?.body as { result?: { content?: { text?: string }[] } })?.result?.content?.[0]?.text ?? ''
}
const suggest = (find: string, replace: string, extra: Record<string, unknown> = {}) => tool('propose_edit', { file: 'main.tex', find, replace, why: 'It reads better.', ...extra })
const at = () => new URLSearchParams({ epic, project })
type Listed = { proposals: { id: string; held?: string }[]; unread: string | null; said: string }
const listing = () => answer('GET', '/api/proposals', at(), null)!.body as unknown as Listed
const decide = (id: string, decision: string, extra: Record<string, unknown> = {}) =>
  answer('POST', '/api/proposal', at(), { id, decision, seen: seenNow(project, epic), ...extra }, TICKET)!
const review = (body: Record<string, unknown>) => answer('POST', '/api/review', at(), body, TICKET)!
const put = (text: string) => {
  mkdirSync(dirname(store), { recursive: true })
  writeFileSync(store, text)
}
const idOf = (said: string) => /Filed as (\S+)\./.exec(said)![1]!
const tokenOf = (said: string) => /Revision token: (\S+)/.exec(said)![1]!

/** A file as 2.24 wrote it: one suggestion waiting. */
function real(): { text: string; id: string; token: string } {
  const said = suggest('about farms', 'about fields')
  const text = readFileSync(store, 'utf8')
  return { text, id: idOf(said), token: tokenOf(said) }
}

const RECORD = { id: 'r1', file: 'main.tex', from: 1, to: 2, text: 'x', was_text: 'y', was: 'h', why: 'w', by: 'an agent', at: 1 }
const UNREADABLE: [string, (good: string) => string][] = [
  ['not JSON', () => 'no such thing'],
  ['half of it', (good) => good.slice(0, Math.floor(good.length / 2))],
  ['an empty file', () => ''],
  ['a list', () => JSON.stringify([RECORD])],
  ['null', () => 'null'],
  ['a newer form', (good) => good.replace('"version":1', '"version":9')],
  ['no form named', (good) => good.replace('"version":1,', '')],
  ['suggestions that are no list', () => JSON.stringify({ version: 1, pending: { r1: RECORD }, outcomes: [] })],
  ['no suggestions in it', () => JSON.stringify({ version: 1, outcomes: [] })],
  ['outcomes that are no list', () => JSON.stringify({ version: 1, pending: [RECORD], outcomes: 'none' })],
]

describe('a file of suggestions that cannot be read', () => {
  for (const [name, make] of UNREADABLE) {
    test(`${name}: kept byte for byte through everything, and said`, () => {
      const bad = make(real().text)
      restartProposals()
      put(bad)

      const list = listing()
      expect(list.proposals).toEqual([])
      expect(list.unread).toContain('cannot be read')
      expect(list.unread).toContain(store)
      expect(tool('list_proposals', {})).toContain('cannot be read')
      expect(tool('list_proposals', {})).not.toContain('Nothing is waiting')
      const refused = suggest('about mills', 'about wheels')
      expect(refused).toContain('cannot be read')
      expect(refused).not.toContain('Filed as')
      expect(tool('revise_edit', { id: 'r1', token: 'x', replace: 'y' })).toContain('cannot be read')
      expect(tool('withdraw_edit', { id: 'r1', token: 'x' })).toContain('cannot be read')
      expect(String((decide('r1', 'accept').body as { error: string }).error)).toContain('cannot be read')
      expect(String((decide('r1', 'reject').body as { error: string }).error)).toContain('cannot be read')
      expect(review({ action: 'decline-reason', id: 'r1', reason: 'no' }).status).toBe(404)
      /* Saving the paper measures every suggestion again, and an accepted change on disk is written down. */
      writeFileSync(main, SOURCE.replace('mills', 'windmills'))
      listing()
      expect(readFileSync(store, 'utf8')).toBe(bad)
      expect(readdirSync(dirname(store)).filter((one) => one.startsWith('suggestions'))).toEqual(['suggestions.json'])
      expect(readFileSync(main, 'utf8')).toBe(SOURCE.replace('mills', 'windmills'))
    })
  }

  test('one this process may not open is kept, also where the folder could be written', () => {
    if (process.getuid?.() === 0) return
    const { text } = real()
    restartProposals()
    chmodSync(store, 0o000)
    expect(listing().unread).toContain('EACCES')
    expect(suggest('about mills', 'about wheels')).toContain('cannot be read')
    chmodSync(store, 0o600)
    expect(readFileSync(store, 'utf8')).toBe(text)
  })

  test('put right, it is read without a restart, and everything in it is there', () => {
    const { text, id } = real()
    restartProposals()
    put(text.slice(0, 40))
    expect(listing().proposals).toEqual([])
    put(text)
    expect(listing().proposals.map((p) => p.id)).toEqual([id])
    expect(listing().unread).toBeNull()
    expect(suggest('about mills', 'about wheels')).toContain('Filed as')
    expect((JSON.parse(readFileSync(store, 'utf8')) as { pending: unknown[] }).pending).toHaveLength(2)
  })

  test('one that became unreadable after it was read: what is held stays on the screen, and nothing is answered or written', () => {
    const { text, id, token } = real()
    const bad = text.replace('"version":1', '"version":2')
    put(bad)
    expect(listing().proposals.map((p) => p.id)).toEqual([id])
    expect(listing().unread).toContain('update Paper')
    for (const decision of ['accept', 'reject']) {
      const done = decide(id, decision)
      expect(done.status).toBe(409)
      expect((done.body as { error: string }).error).toStartWith('Nothing was answered.')
    }
    expect(readFileSync(main, 'utf8')).toBe(SOURCE)
    expect(suggest('about mills', 'about wheels')).toContain('cannot be read')
    expect(suggest('about farms', 'about meadows')).toContain('cannot be read')
    expect(tool('revise_edit', { id, token, why: 'Another.' })).toContain('cannot be read')
    expect(tool('withdraw_edit', { id, token })).toContain('cannot be read')
    expect(review({ action: 'why', id, why: 'Mine.' }).status).toBe(409)
    writeFileSync(main, SOURCE.replace('about farms', 'of farms'))
    expect(listing().proposals[0]!.held).toBeDefined()
    expect(readFileSync(store, 'utf8')).toBe(bad)
    writeFileSync(main, SOURCE)
    put(text)
    listing()
    expect(decide(id, 'accept').status).toBe(200)
    expect(readFileSync(main, 'utf8')).toContain('about fields')
  })

  test('a reason for declining is not written over one that became unreadable either', () => {
    const { id } = real()
    expect(decide(id, 'reject').status).toBe(200)
    const bad = readFileSync(store, 'utf8').slice(0, -20)
    put(bad)
    const done = review({ action: 'decline-reason', id, reason: 'Because.' })
    expect(done.status).toBe(404)
    expect((done.body as { error: string }).error).toContain('cannot be read')
    expect(readFileSync(store, 'utf8')).toBe(bad)
    expect(outcomesFor(project, epic)[0]!.declinedReason).toBeUndefined()
  })

  test('the page says it instead of "none is waiting"', () => {
    real()
    restartProposals()
    put('{')
    const unread = listing().unread!
    const items = headerOf({
      footed: true, tab: 'source', proposals: 0, jump: true, baseline: null, stale: 0, deleted: 0, tabs: [], file: 'main.tex', listed: ['main.tex'], jumps: [], auto: false, log: null, chapter: null, engine: null, compiling: false, ran: null, pages: null, pdf: false, commit: null,
      recent: { count: 0, auto: 0, last: null, options: [] },
      suggest: { stops: 0, position: null, editing: false, busy: false, heard: true, unread },
    } as unknown as Parameters<typeof headerOf>[0])
    const accept = items.find((one) => one.id === 'sg-accept') as { disabled: string }
    expect(accept.disabled).toContain('cannot be read')
    const foot = footerItems({
      file: 'main.tex', main: null, saved: 'clean', failure: null, engine: undefined, compiling: false, ran: null, warnings: 0, pages: null, stale: false, unconfined: null, section: null, page: null,
      suggest: { stops: 0, position: null, noMore: false }, baseline: unread, readOnly: true,
    }).find((one) => one.id === 'baseline') as { level: string; optional: boolean; tooltip: string }
    expect(foot).toMatchObject({ level: 'warn', optional: false })
    expect(foot.tooltip).toContain('cannot be read')
  })

  test('another paper of the same project is not held back by it', () => {
    real()
    const other = join(project, '.kehikot', 'paper', 'b-paper')
    mkdirSync(other, { recursive: true })
    writeFileSync(join(other, 'main.tex'), SOURCE)
    restartProposals()
    put('{')
    expect(tool('propose_edit', { epic: 'b-paper', file: 'main.tex', find: 'about mills', replace: 'about wheels', why: 'Wheels.' })).toContain('Filed as')
    expect(storeTrouble(project, 'b-paper')).toBeNull()
    rmSync(paperState(project, 'b-paper'), { recursive: true, force: true })
  })
})

describe('a file that can be read', () => {
  test('none at all is empty: nothing is said of it, and the first suggestion makes it', () => {
    expect(existsSync(store)).toBe(false)
    expect(listing()).toMatchObject({ proposals: [], unread: null })
    expect(tool('list_proposals', {})).toBe('Nothing is waiting on that paper.')
    expect(suggest('about farms', 'about fields')).toContain('Filed as')
    expect(existsSync(store)).toBe(true)
  })

  test('a record in it that this version cannot show is kept as it is, and said', () => {
    const { text, id } = real()
    const kept = JSON.parse(text) as { version: 1; pending: unknown[]; outcomes: unknown[] }
    const odd = [{ id: 'later', file: 'main.tex', passages: [{ find: 'a', text: 'b' }] }, null, 'words', { id: 'x', text: 'y' }]
    const oddOutcome = { of: 'later', state: 'part' }
    restartProposals()
    put(JSON.stringify({ ...kept, pending: [...odd, ...kept.pending], outcomes: [oddOutcome], seenBy: { later: 1 } }))
    const list = listing()
    expect(list.proposals.map((p) => p.id)).toEqual([id])
    expect(list.unread).toBe('4 suggestions kept here cannot be shown by this version of Paper. They are kept as they are.')
    expect(tool('list_proposals', {})).toContain('4 suggestions kept here cannot be shown')
    /* Answered, the last one this version knows goes; the file does not. */
    expect(decide(id, 'reject').status).toBe(200)
    const after = JSON.parse(readFileSync(store, 'utf8')) as { version: number; pending: unknown[]; outcomes: unknown[]; seenBy: unknown }
    expect(after.version).toBe(1)
    expect(after.pending).toEqual(odd)
    expect(after.outcomes).toContainEqual(oddOutcome)
    expect(after.seenBy).toEqual({ later: 1 })
    expect(outcomesFor(project, epic).map((o) => o.state)).toEqual(['rejected'])
    /* And nothing of it is there twice after a restart. */
    restartProposals()
    listing()
    suggest('about mills', 'about wheels')
    expect((JSON.parse(readFileSync(store, 'utf8')) as { pending: unknown[] }).pending).toHaveLength(odd.length + 1)
  })

  test('what a later version added to a record is written back with it', () => {
    const { text, id } = real()
    const kept = JSON.parse(text) as { pending: Record<string, unknown>[] }
    restartProposals()
    put(JSON.stringify({ ...kept, pending: [{ ...kept.pending[0], filerHash: 'abc' }] }))
    expect(listing().unread).toBeNull()
    suggest('about mills', 'about wheels')
    const after = JSON.parse(readFileSync(store, 'utf8')) as { pending: Record<string, unknown>[] }
    expect(after.pending.find((p) => p.id === id)!.filerHash).toBe('abc')
  })

  test('answered to the last, the file goes as it did', () => {
    const { id, token } = real()
    expect(tool('withdraw_edit', { id, token })).toContain('Withdrew')
    expect(pendingFor(project, epic)).toEqual([])
    expect((JSON.parse(readFileSync(store, 'utf8')) as { outcomes: { state: string }[] }).outcomes[0]!.state).toBe('withdrawn')
  })
})
