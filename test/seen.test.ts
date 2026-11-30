import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TICKET, answerAt as answer } from '../doors.ts'
import { seenOf } from '../latex/seen.ts'
import type { Proposal } from '../latex/propose.ts'
import { forgetAllProposals } from '../proposals.ts'
import { forgetReview } from '../review.ts'

/**
 * The person answers what they saw (#90). An answer named a suggestion by its id,
 * and the id stays when the agent revises it: a press on one version accepted
 * whatever had taken its place since the page drew it.
 */
const SOURCE = ['\\documentclass{article}', '\\begin{document}', 'One old thing here, said plainly.', '', 'Another paragraph, with a tpyo in it.', '', 'A third one, far away from both, with a wrod.', '\\end{document}', ''].join('\n')

let root = ''
let project = ''
let main = ''
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kehikko-paper-seen-')))
  project = join(root, 'work')
  mkdirSync(join(project, '.kehikot', 'paper', 'a'), { recursive: true })
  main = join(project, '.kehikot', 'paper', 'a', 'main.tex')
  writeFileSync(main, SOURCE)
  forgetAllProposals()
  forgetReview(project, 'a')
})
afterEach(() => {
  forgetAllProposals()
  forgetReview(project, 'a')
  rmSync(root, { recursive: true, force: true })
})

const q = () => new URLSearchParams({ epic: 'a', project })
const disk = () => readFileSync(main, 'utf8')
const tool = (name: string, args: Record<string, unknown>): string =>
  (answer('POST', '/mcp', new URLSearchParams(), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project, epic: 'a', ...args } } })!.body as { result: { content: { text: string }[] } }).result.content[0]!.text
const propose = (find: string, replace: string, extra: Record<string, unknown> = {}) => {
  const said = tool('propose_edit', { file: 'main.tex', find, replace, why: 'w', ...extra })
  return { said, id: /(?:Filed as|Revised) (\S+?)[ .]/.exec(said)?.[1] ?? '', token: /token: (\S+)/.exec(said)?.[1] ?? '' }
}
const revise = (one: { id: string; token: string }, replace: string) => expect(tool('revise_edit', { id: one.id, token: one.token, replace, deletes: true })).toStartWith('Revised')
/** What a page that asks now draws. */
const drawn = (): Proposal[] => (answer('GET', '/api/proposals', q(), null)!.body as { proposals: Proposal[] }).proposals
type Body = { ok: boolean; changed?: boolean; error?: string; proposals?: Proposal[] }
const decide = (list: readonly Proposal[], id: string, decision: string, more: Record<string, unknown> = {}) => {
  const reply = answer('POST', '/api/proposal', q(), { id, decision, seen: seenOf(list, id), ...more }, TICKET)!
  return { status: reply.status, body: reply.body as Body }
}
const lookAgain = (got: { status: number; body: Body }) => {
  expect(got.status).toBe(409)
  expect(got.body.ok).toBe(false)
  expect(got.body.changed).toBe(true)
  expect(got.body.error).toMatch(/look at it again/i)
}

describe('an agent’s suggestion', () => {
  test('revised since it was drawn: not accepted, nothing written, and the answer carries the new words', () => {
    const one = propose('old', 'new')
    const page = drawn()
    revise(one, 'UNSEEN')
    const got = decide(page, one.id, 'accept')
    lookAgain(got)
    expect(disk()).toBe(SOURCE)
    expect(got.body.proposals!.find((p) => p.id === one.id)!.asked!.replace).toBe('UNSEEN')
    /* Seen, it can be. */
    expect(decide(got.body.proposals!, one.id, 'accept').status).toBe(200)
    expect(disk()).toContain('One UNSEEN thing')
  })

  test('said again by the same filer through propose_edit: the same', () => {
    const one = propose('old', 'new')
    const page = drawn()
    expect(propose('One old thing', 'One other thing').said).toStartWith('Revised')
    lookAgain(decide(page, one.id, 'accept'))
    expect(disk()).toBe(SOURCE)
  })

  test('the author’s own words over a version they did not see are not accepted either', () => {
    const one = propose('old', 'new')
    const page = drawn()
    revise(one, 'UNSEEN')
    lookAgain(decide(page, one.id, 'accept', { replaces: { [one.id]: 'mine' } }))
    expect(disk()).toBe(SOURCE)
  })

  test('declining words not seen is asked about again too', () => {
    const one = propose('old', 'new')
    const page = drawn()
    revise(one, 'UNSEEN')
    lookAgain(decide(page, one.id, 'reject', { reason: 'No.' }))
    expect(drawn()).toHaveLength(1)
  })

  test('an answer that does not say what was seen is none', () => {
    const one = propose('old', 'new')
    for (const body of [{}, { seen: null }, { seen: 'x' }, { seen: {} }, { seen: { [one.id]: 1 } }]) {
      const reply = answer('POST', '/api/proposal', q(), { id: one.id, decision: 'accept', ...body }, TICKET)!
      expect(reply.status).toBe(409)
    }
    expect(disk()).toBe(SOURCE)
  })

  test('a new reason alone, another place in the file, or a list drawn again are not other words', () => {
    const a = propose('old', 'new')
    const b = propose('tpyo', 'typo')
    const page = drawn()
    tool('revise_edit', { id: b.id, token: b.token, why: 'Another reason.' })
    expect(decide(page, a.id, 'accept').status).toBe(200)
    writeFileSync(main, disk().replace('\\begin{document}', '\\begin{document}\nAn added line.'))
    drawn()
    expect(decide(page, b.id, 'accept').status).toBe(200)
    expect(disk()).toContain('a typo in it')
  })
})

describe('what goes with it', () => {
  test('a group that has grown, or one of whose members changed, is looked at again', () => {
    const a = propose('old', 'new', { group: 'g' })
    const b = propose('tpyo', 'typo', { group: 'g' })
    const before = drawn()
    propose('wrod', 'word', { group: 'g' })
    lookAgain(decide(before, a.id, 'accept'))
    const grown = drawn()
    revise(b, 'UNSEEN')
    lookAgain(decide(grown, a.id, 'accept'))
    lookAgain(decide(grown, a.id, 'reject'))
    expect(disk()).toBe(SOURCE)
    expect(decide(drawn(), a.id, 'accept').status).toBe(200)
  })

  test('another filer’s version that arrived since is set aside by an accept, never written; declining the item is not declining it unseen', () => {
    const a = propose('One old thing', 'One new thing', { agent: 'a' })
    const page = drawn()
    const b = propose('One old thing', 'One UNSEEN thing', { agent: 'b' })
    lookAgain(decide(page, a.id, 'reject'))
    expect(decide(page, a.id, 'accept').status).toBe(200)
    expect(disk()).toContain('One new thing')
    expect(tool('list_proposals', {})).toMatch(new RegExp(`${b.id}.*superseded`))
  })
})

describe('a change found in the files', () => {
  const change = (text: string) => writeFileSync(main, SOURCE.replace('a tpyo in it', text))

  test('written over again since it was drawn: neither accepted nor put back', () => {
    drawn()
    change('a typo in it')
    const page = drawn()
    expect(page).toHaveLength(1)
    change('a UNSEEN in it')
    lookAgain(decide(page, page[0]!.id, 'accept'))
    lookAgain(decide(page, page[0]!.id, 'reject'))
    expect(disk()).toContain('a UNSEEN in it')
    expect(drawn()).toHaveLength(1)
    expect(decide(drawn(), drawn()[0]!.id, 'reject').status).toBe(200)
    expect(disk()).toBe(SOURCE)
  })

  test('rewritten so that it is another change altogether: the one that was drawn is not there, and the list comes with the answer', () => {
    drawn()
    change('a typo in it')
    const page = drawn()
    change('quite other words')
    const got = decide(page, page[0]!.id, 'accept')
    expect(got.status).toBe(404)
    expect(got.body.changed).toBe(true)
    expect(got.body.proposals).toHaveLength(1)
    expect(got.body.proposals![0]!.id).not.toBe(page[0]!.id)
    expect(drawn()).toHaveLength(1)
  })

  test('another one that joined its group since: the same', () => {
    drawn()
    change('a typo in it')
    const page = drawn()
    writeFileSync(main, disk().replace('a wrod', 'a word'))
    const now = drawn()
    expect(now.length).toBeGreaterThan(1)
    expect(new Set(now.map((p) => p.group)).size).toBe(1)
    lookAgain(decide(page, page[0]!.id, 'reject'))
    expect(disk()).toContain('a word')
  })

  test('a new file that changed since: not staged, and not deleted', () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: project, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 's', GIT_AUTHOR_EMAIL: 's@example.invalid', GIT_COMMITTER_NAME: 's', GIT_COMMITTER_EMAIL: 's@example.invalid' } })
    writeFileSync(main, SOURCE.replace('\\end{document}', '\\input{more}\n\\end{document}'))
    git('init', '-q')
    git('add', '-A')
    git('commit', '-q', '-m', 'seed')
    const more = join(project, '.kehikot', 'paper', 'a', 'more.tex')
    writeFileSync(more, 'One.\n')
    const page = drawn()
    const one = page.find((p) => p.kind === 'new')!
    writeFileSync(more, 'UNSEEN.\n')
    lookAgain(decide(page, one.id, 'accept'))
    lookAgain(decide(page, one.id, 'reject', { confirm: true }))
    expect(existsSync(more)).toBe(true)
    expect(git('diff', '--cached', '--name-only').toString()).toBe('')
  })
})
