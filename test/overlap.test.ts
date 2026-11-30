import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TICKET, answerAt as answer } from '../doors.ts'
import { carry, joined, passageOf, propose, restOf, standsIn, withRanges, type Proposal } from '../latex/propose.ts'
import { wordsOf } from '../latex/seen.ts'
import { paperState } from '../machine.ts'
import { filedAt, forgetAllProposals, outcomesFor, restartProposals } from './overlap-kit.ts'
import { forgetReview } from '../review.ts'
import { hashOf } from '../store.ts'
import { seenNow } from './seen-now.ts'

/**
 * Two suggestions may quote overlapping text while changing words that only
 * touch. Both could be accepted, and the second was moved by the change in
 * length without a look at the passage it quotes: "two agents want" → "one
 * agent wants" and "agents want" → "agents wanted" made "one agent wantsed".
 * After an accept, what quotes the words that changed, or words beside them, is
 * looked for again by its own words; whole and in one place it stays, and
 * otherwise it is kept, listed as out of date, and not accepted.
 */
const LINE = 'In this study two agents want the same farm.'
const SOURCE = ['\\begin{document}', LINE, '', 'Elsewhere a barn has a door.', '\\end{document}', ''].join('\n')
const ONE = ['two agents want', 'one agent wants'] as const
const ED = ['agents want', 'agents wanted'] as const

let root = ''
let project = ''
let main = ''
const epic = 'a-paper'

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kehikko-paper-overlap-')))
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

function tool(name: string, args: Record<string, unknown>): string {
  const reply = answer('POST', '/mcp', new URLSearchParams(), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project, epic, ...args } } })
  return (reply?.body as { result: { content: { text: string }[] } }).result.content[0]!.text
}
let filer = 0
/** Each by another agent unless told: one filer's second suggestion over its own words is a revision of the first. */
function suggest(find: string, replace: string, extra: Record<string, unknown> = {}): { id: string; token: string; said: string } {
  const said = tool('propose_edit', { file: 'main.tex', find, replace, why: 'It reads better.', agent: `agent-${++filer}`, ...extra })
  return { id: /Filed as (\S+)\./.exec(said)?.[1] ?? said, token: /token: (\S+)/.exec(said)?.[1] ?? '', said }
}
type Body = { ok: boolean; error: string; said: string; stale?: boolean; proposals: Proposal[]; declined: { id: string; how: string }[] }
const query = () => new URLSearchParams({ epic, project })
function accept(id: string, extra: Record<string, unknown> = {}): { status: number; body: Body } {
  const reply = answer('POST', '/api/proposal', query(), { id, decision: 'accept', seen: seenNow(project, epic), ...extra }, TICKET)!
  return { status: reply.status, body: reply.body as unknown as Body }
}
const list = () => (answer('GET', '/api/proposals', query(), null)!.body as unknown as Body).proposals.filter((p) => (p.kind ?? 'staged') === 'staged')
const held = () => list().map((p) => [p.id, p.held])
const disk = () => readFileSync(main, 'utf8')
const line = () => disk().split('\n')[1]
const save = (text: string) => answer('POST', '/api/file', query(), { file: 'main.tex', text, was: hashOf(Buffer.from(disk())) }, TICKET)!
/** Nothing of either half is in the file, and the one that was not taken is still listed. */
function refused(id: string, how: Proposal['held'], was: string): void {
  expect(list().find((p) => p.id === id)?.held).toBe(how)
  const again = accept(id)
  expect(again.status).toBe(409)
  expect(disk()).toBe(was)
  expect(list().map((p) => p.id)).toContain(id)
  expect(outcomesFor(project, epic).find((o) => o.id === id)).toBeUndefined()
}

describe('the second of two that quote overlapping text and change words that touch', () => {
  test('the rewrite first: the other is out of date, named, and never written', () => {
    const one = suggest(...ONE)
    const ed = suggest(...ED)
    expect(ed.said).toContain(`Shares a passage with ${one.id}`)
    const done = accept(one.id)
    expect(done.status).toBe(200)
    expect(line()).toBe('In this study one agent wants the same farm.')
    expect(done.body.said).toContain('“agents want” in main.tex')
    expect(done.body.said).toContain('out of date')
    refused(ed.id, 'gone', disk())
    expect(tool('list_proposals', {})).toContain('out of date (gone)')
  })

  test('the other order: its words are still in the file, but as part of other words', () => {
    const one = suggest(...ONE)
    const ed = suggest(...ED)
    const done = accept(ed.id)
    expect(line()).toBe('In this study two agents wanted the same farm.')
    expect(done.body.said).toContain('“two agents want” in main.tex (a word it begins or ends with was changed)')
    refused(one.id, 'changed', disk())
    expect(accept(one.id).body.error).toContain('changed since it was suggested')
  })

  test('filed in the other order, it is the same', () => {
    for (const first of [0, 1]) {
      forgetAllProposals()
      writeFileSync(main, SOURCE)
      const ed = suggest(...ED)
      const one = suggest(...ONE)
      const [a, b] = first ? [ed, one] : [one, ed]
      expect(accept(a.id).status).toBe(200)
      expect(accept(b.id).status).toBe(409)
      expect(line()).not.toContain('wantsed')
    }
  })

  test('touching at the start of a word, and inside the quote', () => {
    const un = suggest('want the', 'unwant the')
    const red = suggest('two agents want', 'two agents wish')
    expect(accept(un.id).status).toBe(200)
    refused(red.id, 'gone', disk())
    writeFileSync(main, SOURCE)
    const pre = suggest('farm', 'smallfarm')
    const far = suggest('farm.', 'fields.')
    expect(accept(pre.id).status).toBe(200)
    /* An insertion before "farm": the quote "farm." still stands, but in another word. */
    refused(far.id, 'changed', disk())
  })

  test('a number, a hyphen, a command: what would join to it is not the passage any more', () => {
    for (const [before, quote, put, how] of [
      ['costs 3 euros', ['costs 3', 'costs 4'], ['3 euros', '3.5 euros'], 'changed'],
      ['is well in use', ['is well', 'is badly'], ['well in', 'well-known in'], 'changed'],
      ['the agent’s farm', ['the agent', 'an agent'], ['agent’s', 'agent’s-man'], 'changed'],
      ['some words here', ['words here', 'things here'], ['some words', 'some \\words'], 'changed'],
      ['is ä end', ['is ä', 'was ä'], ['ä end', 'äö end'], 'changed'],
    ] as const) {
      forgetAllProposals()
      writeFileSync(main, SOURCE.replace(LINE, before))
      const a = suggest(quote[0], quote[1])
      const b = suggest(put[0], put[1])
      expect(accept(b.id).status).toBe(200)
      refused(a.id, how, disk())
    }
  })

  test('still whole and in one place: kept, at its place, and what was drawn is what is written', () => {
    const one = suggest(...ONE)
    const badly = suggest('agents want', 'agents want, badly,')
    const done = accept(badly.id)
    expect(done.body.said).toBe('Accepted.')
    expect(held()).toEqual([[one.id, undefined]])
    const now = list()[0]!
    expect(disk().slice(now.from, now.to)).toBe('two agents want')
    expect(accept(one.id).status).toBe(200)
    expect(line()).toBe('In this study one agent wants, badly, the same farm.')
  })

  test('in the file twice after it: held back, not guessed', () => {
    const one = suggest('two agents want', 'one agent wants')
    const twice = suggest('agents want the', 'agents want, as two agents want, the')
    expect(accept(twice.id).status).toBe(200)
    expect(disk().split('two agents want')).toHaveLength(3)
    refused(one.id, 'ambiguous', disk())
  })

  test('elsewhere in the file nothing is different: moved by the change in length, though its words are there twice now', () => {
    const one = suggest('In this study', 'In this study, the door')
    const door = suggest('a door', 'a gate')
    accept(one.id)
    expect(held()).toEqual([[door.id, undefined]])
    writeFileSync(main, SOURCE)
    const copy = suggest('In this study', 'In this study a door')
    list()
    accept(copy.id)
    expect(accept(door.id).status).toBe(200)
    expect(disk()).toContain('a barn has a gate.')
    expect(line()).toContain('In this study a door')
  })

  test('what comes back with its words can be accepted again', () => {
    const one = suggest(...ONE)
    const ed = suggest(...ED)
    accept(one.id)
    expect(held()).toEqual([[ed.id, 'gone']])
    const n = (answer('GET', '/api/proposals', query(), null)!.body as unknown as { accepted: { n: number }[] }).accepted[0]!.n
    expect(answer('POST', '/api/review', query(), { action: 'uncommit', n }, TICKET)!.status).toBe(200)
    expect(held()).toEqual([[ed.id, undefined]])
    expect(accept(ed.id).status).toBe(200)
    expect(line()).toBe('In this study two agents wanted the same farm.')
  })
})

describe('whoever filed it, and however it is accepted', () => {
  test('the person’s own words: what they touch is looked at again', () => {
    const study = suggest('In this study', 'In that study')
    const ed = suggest(...ED)
    const two = suggest('study two', 'study, two')
    /* Their own version reaches further than what was suggested. */
    expect(accept(study.id, { replaces: { [study.id]: 'In this studying' } }).status).toBe(200)
    refused(two.id, 'gone', disk())
    expect(held()).toContainEqual([ed.id, undefined])
    expect(accept(ed.id).status).toBe(200)
    expect(line()).toBe('In this studying two agents wanted the same farm.')
  })

  test('their own words for the second of the two are not laid into the middle of a word either', () => {
    const one = suggest(...ONE)
    const ed = suggest(...ED)
    accept(ed.id)
    const was = disk()
    expect(accept(one.id, { replaces: { [one.id]: 'an agent wants' } }).status).toBe(409)
    expect(disk()).toBe(was)
    expect(held()).toEqual([[one.id, 'changed']])
  })

  test('a group is answered whole: one place out of date holds back all of it, and nothing of it is written', () => {
    const one = suggest(...ONE)
    const ed = suggest(...ED, { group: 'g', agent: 'two' })
    const barn = suggest('a barn', 'a byre', { group: 'g', agent: 'two' })
    expect(accept(one.id).status).toBe(200)
    const was = disk()
    expect(accept(barn.id).status).toBe(409)
    expect(accept(ed.id).status).toBe(409)
    expect(disk()).toBe(was)
    expect(held()).toEqual([[ed.id, 'gone'], [barn.id, undefined]])
  })

  test('accepted as a group, every place of it is looked at by the others', () => {
    const ed = suggest(...ED)
    const same = suggest('the same', 'that same')
    const barn = suggest('a barn has', 'a barn had')
    const a = suggest('two agents want', 'one agent wants', { group: 'g', agent: 'two' })
    suggest('a barn', 'one barn', { group: 'g', agent: 'two' })
    expect(accept(a.id).status).toBe(200)
    expect(held()).toEqual([[ed.id, 'gone'], [same.id, undefined], [barn.id, 'gone']])
    expect(accept(same.id).status).toBe(200)
    expect(disk()).toContain('one agent wants that same farm.')
    expect(disk()).toContain('Elsewhere one barn has a door.')
  })

  test('a group whose own places would run together is not filed, revised into, or accepted', () => {
    const one = suggest(...ONE, { group: 'g', agent: 'two' })
    const ed = suggest(...ED, { group: 'g', agent: 'two' })
    expect(ed.said).toContain('wantsed')
    expect(ed.said).not.toContain('Filed as')
    const soon = suggest('agents want', 'agents soon want', { group: 'g', agent: 'two' })
    /* Conflicts with the first, as before. */
    expect(soon.said).toContain('covers the same words')
    /* One an older Paper filed. */
    forgetAllProposals()
    const a = suggest(...ONE, { agent: 'two' })
    const b = suggest(...ED, { agent: 'three' })
    filedAt(project, epic, (all) => all.map((p) => ({ ...p, group: 'g' })))
    const done = accept(a.id)
    expect(done.status).toBe(409)
    expect(done.body.error).toContain('wantsed')
    expect(disk()).toBe(SOURCE)
    expect(held()).toEqual([[a.id, undefined], [b.id, undefined]])
    void one
  })

  test('a group is only refused where its places would run together', () => {
    const one = suggest(...ONE, { group: 'g', agent: 'two' })
    const comma = suggest('agents want the', 'agents want, the', { group: 'g', agent: 'two' })
    expect(comma.said).toContain('Filed as')
    expect(accept(one.id).status).toBe(200)
    expect(line()).toBe('In this study one agent wants, the same farm.')
    /* Two halves of one word, and neither quotes the other's. */
    writeFileSync(main, SOURCE.replace('farm', 'farmland'))
    const farm = suggest('farm', 'mead', { group: 'h', agent: 'two' })
    expect(suggest('land', 'ow', { group: 'h', agent: 'two' }).said).toContain('Filed as')
    expect(accept(farm.id).status).toBe(200)
    expect(line()).toContain('the same meadow.')
  })

  test('nor revised into running together', () => {
    suggest(...ONE, { group: 'g', agent: 'two' })
    const that = suggest('agents want the same', 'agents want that same', { group: 'g', agent: 'two' })
    expect(that.said).toContain('Filed as')
    const said = tool('revise_edit', { id: that.id, token: that.token, replace: 'agents wanted the same', deletes: true })
    expect(said).toContain('wantsed')
    expect(said).not.toContain('Revised')
    expect(list().find((p) => p.id === that.id)!.asked!.replace).toBe('agents want that same')
  })

  test('what an accept puts back is found by the ones that were out of date, and only what it leaves out is said', () => {
    const one = suggest(...ONE)
    accept(suggest(...ED).id)
    expect(held()).toEqual([[one.id, 'changed']])
    const door = accept(suggest('a door', 'a gate').id)
    expect(door.body.said).toBe('Accepted.')
    expect(held()).toEqual([[one.id, 'changed']])
    expect(accept(suggest('agents wanted', 'agents want').id).body.said).toBe('Accepted.')
    expect(held()).toEqual([[one.id, undefined]])
    expect(accept(one.id).status).toBe(200)
    expect(line()).toBe('In this study one agent wants the same farm.')
  })

  test('several places of a group above it, of very different lengths', () => {
    writeFileSync(main, SOURCE.replace(LINE, `A long sentence that goes. ${LINE}`))
    const door = suggest('a door', 'a gate')
    const goes = suggest('A long sentence that goes. ', '', { group: 'g', agent: 'two' })
    suggest('Elsewhere a barn', 'A barn', { group: 'g', agent: 'two' })
    expect(accept(goes.id).status).toBe(200)
    expect(held()).toEqual([[door.id, undefined]])
    const now = list()[0]!
    expect(now.was).toBe(hashOf(Buffer.from(disk())))
    expect(accept(door.id).status).toBe(200)
    expect(disk()).toBe(SOURCE.replace('Elsewhere a barn', 'A barn').replace('a door', 'a gate'))
  })

  test('many are named by three and a number', () => {
    const quotes = ['In this study two', 'study two', 'two agents', 'two agents want the', 'this study two']
    const all = quotes.map((find, i) => suggest(find, find.replace(/(In this study|study|agents|agents want the|this study)/, (w) => `${w}${'!'.repeat(i + 1)}`)))
    expect(all.every((one) => one.said.includes('Filed as'))).toBe(true)
    const said = accept(suggest(' two ', ' three ').id).body.said
    expect(said).toMatch(/\d other suggestions quote words this changed and are out of date: “.*”.*; “.*”.*; “.*”.*; and \d more\./)
    expect(said.split('“')).toHaveLength(4)
  })

  test('revised, it is not put back in the middle of a word', () => {
    const one = suggest(...ONE)
    const ed = suggest(...ED)
    accept(ed.id)
    const said = tool('revise_edit', { id: one.id, token: one.token, replace: 'one agent wants', deletes: true })
    expect(said).not.toContain('Revised')
    expect(said).toContain('withdraw_edit')
    refused(one.id, 'changed', disk())
  })

  test('a press on what was drawn before the first was accepted', () => {
    const one = suggest(...ONE)
    const ed = suggest(...ED)
    const seen = seenNow(project, epic)
    expect(accept(one.id, { seen }).status).toBe(200)
    const was = disk()
    const late = accept(ed.id, { seen })
    expect(late.status).toBe(409)
    expect(disk()).toBe(was)
    /* The words are the same ones: it is not because of them that it was refused. */
    expect(seen[ed.id]).toBe(wordsOf(list()[0]!))
  })

  test('one filed against another text than the accept was made of is measured, not moved', () => {
    const door = suggest('a door', 'a gate')
    writeFileSync(main, `% A line above.\n${SOURCE}`)
    const one = suggest(...ONE)
    /* No list read between: the door one is still of the first text. */
    expect(accept(one.id).status).toBe(200)
    expect(accept(door.id).status).toBe(200)
    expect(disk()).toBe(`% A line above.\n${SOURCE.replace('two agents want', 'one agent wants').replace('a door', 'a gate')}`)
  })

  test('nor is it at home in a text where its old place holds its words by chance', () => {
    const door = suggest('a door', 'a gate')
    writeFileSync(main, `${SOURCE}% Beside a door.\n`)
    const one = suggest(...ONE)
    expect(accept(one.id).status).toBe(200)
    expect(held()).toEqual([[door.id, 'ambiguous']])
  })

  test('saying it again is measured against what is there, and loses nothing unseen', () => {
    const one = suggest(...ONE, { agent: 'same' })
    const ed = suggest('two agents', 'three agents')
    const again = tool('propose_edit', { file: 'main.tex', find: 'two agents want the', replace: 'one agent wants the', why: 'w', agent: 'same' })
    expect(again).toContain(`Revised ${one.id}`)
    expect(accept(one.id).status).toBe(200)
    expect(line()).toBe('In this study one agent wants the same farm.')
    expect(list().map((p) => p.id)).not.toContain(ed.id)
    expect(outcomesFor(project, epic).find((o) => o.id === ed.id)!.supersededBy).toBe(one.id)
  })
})

describe('changed on disk', () => {
  test('an editor that writes the other half: out of date, not written into a word', () => {
    const one = suggest(...ONE)
    list()
    writeFileSync(main, SOURCE.replace('agents want', 'agents wanted'))
    const was = disk()
    expect(accept(one.id).status).toBe(409)
    refused(one.id, 'changed', was)
    expect(accept(one.id).body.error).toContain('changed since it was suggested')
    writeFileSync(main, SOURCE)
    expect(held()).toEqual([[one.id, undefined]])
  })

  test('the same from the page’s own editor', () => {
    const one = suggest(...ONE)
    list()
    const body = save(SOURCE.replace('agents want', 'agents wanted')).body as unknown as Body
    expect(body.said).toContain('out of date')
    refused(one.id, 'changed', disk())
  })

  test('a quote that began or ended inside a word is still one, wherever the rest of that word is the same', () => {
    const half = suggest('gents wan', 'gents wis')
    const other = suggest('a barn', 'a byre')
    writeFileSync(main, SOURCE.replace('In this', 'In that'))
    expect(held()).toEqual([[half.id, undefined], [other.id, undefined]])
    /* Said again by the same filer, with other halves of words. */
    const again = tool('propose_edit', { file: 'main.tex', find: 'ents wan', replace: 'ents wis', why: 'w', agent: `agent-${filer - 1}` })
    expect(again).toContain(`Revised ${half.id}`)
    writeFileSync(main, disk().replace('In that', 'In this'))
    expect(held()).toEqual([[half.id, undefined], [other.id, undefined]])
    accept(other.id)
    save(disk().replace('farm', 'field'))
    expect(held()).toEqual([[half.id, undefined]])
    restartProposals()
    expect(held()).toEqual([[half.id, undefined]])
    writeFileSync(main, disk().replace('In this', 'In every'))
    expect(held()).toEqual([[half.id, undefined]])
    writeFileSync(main, disk().replace('want', 'wanton'))
    expect(held()).toEqual([[half.id, 'changed']])
  })

  test('the rest of a word a quote ends in, accepted: not whole', () => {
    const half = suggest('agents wan', 'agents wis')
    const ted = suggest('want the', 'wanted the')
    accept(ted.id)
    refused(half.id, 'changed', disk())
  })
})

describe('across a restart', () => {
  test('kept as it was left, out of date, and what is untouched can be accepted', () => {
    const one = suggest(...ONE)
    const ed = suggest(...ED)
    const door = suggest('a door', 'a gate')
    accept(one.id)
    restartProposals()
    expect(held()).toEqual([[ed.id, 'gone'], [door.id, undefined]])
    refused(ed.id, 'gone', disk())
    expect(accept(door.id).status).toBe(200)
    expect(disk()).toContain('a gate')
  })

  test('the other order, restarted: not found whole again by an unrelated change', () => {
    const one = suggest(...ONE)
    const ed = suggest(...ED)
    accept(ed.id)
    restartProposals()
    refused(one.id, 'changed', disk())
    writeFileSync(main, disk().replace('a barn', 'one barn'))
    refused(one.id, 'changed', disk())
  })

  test('one an older Paper had already moved over other words: found out when it is read, and when it is accepted', () => {
    const ed = suggest(...ED)
    const text = SOURCE.replace('two agents want', 'one agent wants')
    for (const read of [true, false]) {
      writeFileSync(main, text)
      const at = Buffer.from(text).indexOf('wants') + 5
      filedAt(project, epic, (all) => all.map((p) => ({ ...p, from: at, to: at, was_text: '', was: hashOf(Buffer.from(text)), held: undefined })))
      if (read) expect(held()).toEqual([[ed.id, 'gone']])
      const done = accept(ed.id)
      expect(done.status).toBe(409)
      expect(done.body.ok).toBe(false)
      expect(disk()).toBe(text)
      expect(held()).toEqual([[ed.id, 'gone']])
    }
  })

  test('one whose place is wrong and whose words are there: put where they are, and taken on the next press', () => {
    const door = suggest('a door', 'a gate')
    filedAt(project, epic, (all) => all.map((p) => ({ ...p, from: p.from - 5, to: p.to - 5 })))
    const first = accept(door.id)
    expect(first.status).toBe(409)
    expect(first.body.error).toContain('not where it was')
    expect(disk()).toBe(SOURCE)
    expect(held()).toEqual([[door.id, undefined]])
    expect(accept(door.id).status).toBe(200)
    expect(disk()).toBe(SOURCE.replace('a door', 'a gate'))
  })

  test('and where another is accepted before anything was read', () => {
    const door = suggest('a door', 'a gate')
    const one = suggest(...ONE)
    filedAt(project, epic, (all) => all.map((p) => (p.id === door.id ? { ...p, from: p.from - 5, to: p.to - 5 } : p)))
    expect(accept(one.id).status).toBe(200)
    expect(held()).toEqual([[door.id, undefined]])
    expect(accept(door.id).status).toBe(200)
    expect(disk()).toBe(SOURCE.replace('two agents want', 'one agent wants').replace('a door', 'a gate'))
  })

  test('stored in the form it was, with nothing added', () => {
    const one = suggest(...ONE)
    const ed = suggest(...ED)
    const keys = () => (JSON.parse(readFileSync(join(paperState(project, epic), 'suggestions.json'), 'utf8')) as { pending: object[] }).pending.map((p) => Object.keys(p).sort())
    const before = keys()[1]!
    accept(one.id)
    expect(keys()).toEqual([[...before, 'held'].sort()])
    void ed
  })
})

describe('the arithmetic and the look, over many texts', () => {
  test('what is not held stands whole at its place, beside what it stood beside; what nothing touched is never held', () => {
    let seed = 7
    const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
    const words = ['ä', 'päivä', 'a', 'ab', 'abc', ' ', ' ', '\n', '3', '.', ',', '-', '’', '\\', '𝒳', 'e\u0301', '{', '}']
    const some = (n: number) => Array.from({ length: n }, () => words[random(words.length)]!).join('')
    let live = 0
    let out = 0
    let far = 0
    for (let i = 0; i < 10000; i++) {
      const source = some(30)
      const make = (): Proposal | null => {
        const units = [...source]
        const at = random(units.length - 1)
        const find = units.slice(at, at + 1 + random(6)).join('')
        const keep = [...find]
        const cut = random(keep.length + 1)
        const replace = [...keep.slice(0, cut), some(random(3)), ...keep.slice(cut + random(3))].join('')
        const made = propose(source, find, replace)
        return 'why' in made ? null : { ...made, id: 'x', file: 'f', was: 'h', why: '', by: '', at: 0, asked: { find, replace } }
      }
      const a = make()
      const b = make()
      if (!a || !b) continue
      const before = Buffer.from(source)
      const edits = [{ from: a.from, to: a.to, text: a.text }]
      const after = withRanges(before, edits)
      const now = carry(b, { file: 'f', was: 'h', edits, before, after }, 'h2')
      const was = passageOf(b)!
      if (!now.held) {
        live += 1
        expect(now.was).toBe('h2')
        expect(standsIn(now, after)).toBe(true)
        const is = passageOf(now)!
        expect(restOf(after, is.from, is.to)).toEqual(restOf(before, was.from, was.to))
      } else {
        out += 1
        expect(now.asked).toEqual(b.asked)
        expect(now.text).toBe(b.text)
      }
      if (a.to + 12 < was.from || a.from > was.to + 12) {
        /* Nothing of one word reaches twelve bytes, past a space. */
        const between = before.subarray(Math.min(a.to, was.to), Math.max(a.from, was.from)).toString()
        if (!between.includes(' ')) continue
        far += 1
        expect(now.held).toBeUndefined()
        expect(now.from).toBe(a.to <= b.from ? b.from + Buffer.byteLength(a.text) - (a.to - a.from) : b.from)
      }
    }
    expect(live).toBeGreaterThan(300)
    expect(out).toBeGreaterThan(300)
    expect(far).toBeGreaterThan(200)
  })

  test('one kept without the passage it was quoted in: only its own words can be looked at', () => {
    const source = 'In two agents want it'
    const before = Buffer.from(source)
    const at = (from: number, to: number): Proposal => ({ id: 'x', file: 'f', from, to, text: 'new', was_text: source.slice(from, to), was: 'h', why: '', by: '', at: 0 })
    const after = (p: Proposal, from: number, to: number, text: string) => {
      const edits = [{ from, to, text }]
      return carry(p, { file: 'f', was: 'h', edits, before, after: withRanges(before, edits) }, 'h2')
    }
    /* "want" is 14..18. */
    expect(after(at(14, 18), 3, 6, 'three')).toMatchObject({ from: 16, to: 20, was: 'h2' })
    expect(after(at(14, 18), 18, 18, ' to')).toMatchObject({ from: 14, to: 18, was: 'h2' })
    expect(after(at(14, 18), 18, 18, 'ed').held).toBe('gone')
    expect(after(at(14, 18), 13, 14, '').held).toBe('gone')
    expect(after(at(14, 18), 15, 16, 'i').held).toBe('gone')
    expect(after(at(18, 18), 14, 18, 'wish').held).toBe('gone')
    expect(after(at(18, 18), 3, 6, 'ten')).toMatchObject({ from: 18, to: 18, was: 'h2' })
    const bad = { ...at(14, 18), text: 'ish', asked: { find: 'want', replace: 'wish' } }
    expect(passageOf(bad)).toBeNull()
    const ish = { ...at(15, 18), text: 'ish', asked: { find: 'want', replace: 'wish' } }
    expect(passageOf(ish)).toEqual({ from: 14, to: 18 })
    expect(passageOf({ ...ish, text: 'ash' })).toBeNull()
    expect(after(bad, 3, 6, 'ten')).toMatchObject({ from: 15, to: 18, text: 'ish' })
  })

  test('what makes one word of two stretches, and what does not', () => {
    for (const [l, r] of [['want', 'ed'], ['ä', 'ö'], ['3', '.5'], ['3.', '5'], ['3', ',5'], ['well', '-known'], ['well-', 'known'], ['agent', '’s'], ['a\\', 'b'], ['\\emph', 'asis'], ['e', '\u0301'], ['x_', '1'], ['𝒳', '1']] as const) {
      expect([l, r, joined(l, r)]).toEqual([l, r, true])
    }
    for (const [l, r] of [['want', ' it'], ['want', ', it'], ['want', '.'], ['want', '--'], ['pages 3', '--5'], ['a.', 'b'], ['3', '. x'], ['a\\\\', 'b'], ['{', 'a'], ['a', '}'], ['a', '\\b'], ['', 'a'], ['a', ''], ['a ', 'b'], ['a-', ' b']] as const) {
      expect([l, r, joined(l, r)]).toEqual([l, r, false])
    }
  })
})
