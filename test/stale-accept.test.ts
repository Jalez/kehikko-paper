import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TICKET, answerAt as answer } from '../doors.ts'
import { forgetAllProposals, outcomesFor, pendingFor } from '../proposals.ts'
import { forgetReview } from '../review.ts'
import { seenNow } from './seen-now.ts'

/**
 * Accept on text that changed underneath: nothing is accepted, and nothing is
 * lost (#90, step 0). It used to drop the suggestion, or the whole group, and
 * list it nowhere, against "never dropped" in the README.
 */

const SOURCE = [
  '\\begin{document}',
  'The first sentence is about farms and their fences.',
  '',
  'The second sentence is about mills and their wheels.',
  '',
  'The third sentence is about barns and their doors.',
  '\\end{document}',
  '',
].join('\n')

let root = ''
let project = ''
let main = ''
const epic = 'a-paper'

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kehikko-paper-stale-')))
  project = join(root, 'work')
  const paper = join(project, '.kehikot', 'paper', epic)
  mkdirSync(paper, { recursive: true })
  main = join(paper, 'main.tex')
  writeFileSync(main, SOURCE)
  forgetAllProposals()
})

afterEach(() => {
  forgetAllProposals()
  forgetReview(project, epic)
  rmSync(root, { recursive: true, force: true })
})

function suggest(find: string, replace: string, group?: string): string {
  const reply = answer('POST', '/mcp', new URLSearchParams(), {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'propose_edit', arguments: { project, epic, file: 'main.tex', find, replace, why: 'It reads better.', ...(group ? { group } : {}) } },
  })
  const text = (reply?.body as { result: { content: { text: string }[] } }).result.content[0]!.text
  return /Filed as (\S+)\./.exec(text)![1]!
}
type Body = { ok: boolean; error: string; stale?: boolean; proposals: { id: string; kind?: string; held?: string }[]; paper: { hashes: Record<string, string> } }
function accept(id: string, extra: Record<string, unknown> = {}): { status: number; body: Body } {
  const reply = answer('POST', '/api/proposal', new URLSearchParams({ epic, project }), { id, decision: 'accept', seen: seenNow(project, epic), ...extra }, TICKET)!
  return { status: reply.status, body: reply.body as unknown as Body }
}
const staged = (body: Body) => body.proposals.filter((p) => (p.kind ?? 'staged') === 'staged')
const disk = () => readFileSync(main, 'utf8')
const became = () => outcomesFor(project, epic).map((o) => o.state)

describe('a stale Accept', () => {
  test('keeps the suggestion where its words are now, accepts nothing, and takes it on the next press', () => {
    const id = suggest('about mills', 'about watermills')
    const moved = SOURCE.replace('about farms', 'about every one of the farms')
    writeFileSync(main, moved)
    const first = accept(id)
    expect(first.status).toBe(409)
    expect(first.body.stale).toBe(true)
    expect(first.body.error).toContain('Nothing was accepted; the suggestion now sits on the text as it is')
    expect(disk()).toBe(moved)
    expect(staged(first.body).map((p) => [p.id, p.held])).toEqual([[id, undefined]])
    expect(first.body.paper.hashes['main.tex']).toBeDefined()
    expect(became()).toEqual([])
    const second = accept(id)
    expect(second.status).toBe(200)
    expect(disk()).toBe(moved.replace('about mills', 'about watermills'))
  })

  test('names one it cannot find, and keeps it listed as out of date', () => {
    const id = suggest('The second sentence is about mills and their wheels.', 'The second sentence is about watermills and their wheels.')
    const gone = SOURCE.replace('The second sentence is about mills and their wheels.', 'Nothing of it.')
    writeFileSync(main, gone)
    const done = accept(id)
    expect(done.status).toBe(409)
    expect(done.body.error).toContain('“The second sentence is about mills and their wheels.” in main.tex (it is not in the file any more)')
    expect(done.body.error).toContain('Nothing was accepted.')
    expect(done.body.error).toContain('kept')
    expect(staged(done.body).map((p) => [p.id, p.held])).toEqual([[id, 'gone']])
    expect(disk()).toBe(gone)
    expect(became()).toEqual([])
    /* And it comes back with its words. */
    writeFileSync(main, SOURCE)
    answer('GET', '/api/proposals', new URLSearchParams({ epic, project }), null)
    expect(pendingFor(project, epic).map((p) => p.held)).toEqual([undefined])
  })

  test('says which way: rewritten in part, or there more than once', () => {
    const a = suggest('The first sentence is about farms and their fences.', 'The first sentence is about fields and their fences.')
    writeFileSync(main, SOURCE.replace('farms and their', 'farms or some other'))
    expect(accept(a).body.error).toContain('part of it was rewritten')
    const b = suggest('about barns', 'about byres')
    writeFileSync(main, `${SOURCE}% about barns\n`)
    expect(accept(b).body.error).toContain('it is in the file more than once')
    expect(pendingFor(project, epic).map((p) => p.held)).toEqual([undefined, 'ambiguous'])
    expect(became()).toEqual([])
  })

  test('a group is kept whole, and applied whole on the next press', () => {
    const one = suggest('about farms', 'about fields', 'g')
    const two = suggest('about mills', 'about wheels', 'g')
    const moved = SOURCE.replace('barns', 'old barns')
    writeFileSync(main, moved)
    const done = accept(one)
    expect(done.status).toBe(409)
    expect(staged(done.body).map((p) => p.id).sort()).toEqual([one, two].sort())
    expect(done.body.error).toContain('the suggestions now sit on the text as it is')
    expect(disk()).toBe(moved)
    expect(accept(two).status).toBe(200)
    expect(disk()).toBe(moved.replace('about farms', 'about fields').replace('about mills', 'about wheels'))
  })

  test('a group filed across a change of the file is measured as one, not dropped', () => {
    const one = suggest('about farms', 'about fields', 'g')
    const moved = SOURCE.replace('barns', 'old barns')
    writeFileSync(main, moved)
    const two = suggest('about mills', 'about wheels', 'g')
    expect(new Set(pendingFor(project, epic).map((p) => p.was)).size).toBe(2)
    const done = accept(two)
    expect(done.status).toBe(409)
    expect(staged(done.body).map((p) => p.id).sort()).toEqual([one, two].sort())
    expect(disk()).toBe(moved)
    expect(became()).toEqual([])
    expect(accept(one).status).toBe(200)
    expect(disk()).toBe(moved.replace('about farms', 'about fields').replace('about mills', 'about wheels'))
  })

  test('a group of which one can no longer be found is kept whole, and nothing of it is written', () => {
    const one = suggest('about farms', 'about fields', 'g')
    const two = suggest('The second sentence is about mills', 'The second sentence is about wheels', 'g')
    const moved = SOURCE.replace('The second sentence is about mills and their wheels.', 'Nothing of it.')
    writeFileSync(main, moved)
    const done = accept(one)
    expect(done.status).toBe(409)
    expect(done.body.error).toContain('A suggestion could not be found in the text as it is now')
    expect(staged(done.body).map((p) => [p.id, p.held])).toEqual([[one, undefined], [two, 'gone']])
    expect(accept(one).status).toBe(409)
    expect(disk()).toBe(moved)
    expect(became()).toEqual([])
  })

  /* The members were measured again only after the check that none is held, and a held one's place is a guess: what
     it proposed was written over whatever was drawn for it, or at the start of the file. */
  test('my version of one member of a group never writes another over a guess', () => {
    const one = suggest('about farms', 'about fields', 'g')
    const two = suggest('The second sentence is about mills', 'The second sentence is about wheels', 'g')
    for (const moved of [
      SOURCE.replace('The second sentence is about mills and their wheels.', 'Nothing of it.'),
      SOURCE.replace('The second sentence is about mills', 'The second sentence is of mills'),
    ]) {
      writeFileSync(main, SOURCE)
      answer('GET', '/api/proposals', new URLSearchParams({ epic, project }), null)
      writeFileSync(main, moved)
      const done = accept(one, { replaces: { [one]: 'about meadows' } })
      expect(done.status).toBe(409)
      expect(disk()).toBe(moved)
      expect(staged(done.body).map((p) => p.id).sort()).toEqual([one, two].sort())
    }
  })

  test('my version is laid over the text as it is now, where its words are still there', () => {
    const id = suggest('about mills', 'about watermills')
    const moved = SOURCE.replace('about farms', 'about every one of the farms')
    writeFileSync(main, moved)
    expect(accept(id, { replaces: { [id]: 'about windmills' } }).status).toBe(200)
    expect(disk()).toBe(moved.replace('about mills', 'about windmills'))
  })

  test('one that could not be written is still waiting', () => {
    if (process.getuid?.() === 0) return
    const id = suggest('about mills', 'about watermills')
    const folder = join(main, '..')
    chmodSync(folder, 0o555)
    const done = accept(id)
    chmodSync(folder, 0o755)
    expect(done.body.ok).toBe(false)
    expect(done.body.error).toContain('still waiting')
    expect(pendingFor(project, epic).map((p) => p.id)).toEqual([id])
    expect(became()).toEqual([])
    expect(accept(id).status).toBe(200)
  })

  test('a file that is gone keeps it, and says so', () => {
    const id = suggest('about mills', 'about watermills')
    rmSync(main)
    const done = accept(id)
    expect(done.body.ok).toBe(false)
    expect(pendingFor(project, epic).map((p) => p.id)).toEqual([id])
    writeFileSync(main, SOURCE)
    answer('GET', '/api/proposals', new URLSearchParams({ epic, project }), null)
    expect(accept(id).status).toBe(200)
  })
})
