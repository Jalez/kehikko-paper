import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TICKET, answerAt as answer } from '../doors.ts'
import { forgetAllProposals } from '../proposals.ts'
import { seenNow } from './seen-now.ts'

/**
 * `propose_edit { text }` (#90): the whole file as an agent suggests it, diffed by Paper. One way in
 * for a change, as a file edited directly already is: every place that differs is a suggestion of its
 * own, answered at that place, with every removed word in it; sending the file again revises; and
 * what the text leaves alone can never be dropped by accepting.
 */
const SOURCE = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\section{How a markdup is built \\label{sec:how}}',
  '',
  'The editor keeps a script. It holds the lines a person says.',
  '',
  '\\begin{itemize}',
  '  \\item The first point is short.',
  '  \\item The second point is longer than the first one.',
  '\\end{itemize}',
  '',
  'Nothing else changes.',
  '\\end{document}',
  '',
].join('\n')

let root = ''
let project = ''
let main = ''

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kehikko-paper-whole-')))
  project = join(root, 'work')
  const paper = join(project, '.kehikot', 'paper', 'a-paper')
  mkdirSync(paper, { recursive: true })
  main = join(paper, 'main.tex')
  writeFileSync(main, SOURCE)
  forgetAllProposals()
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  forgetAllProposals()
})

const disk = () => readFileSync(main, 'utf8')
function tool(name: string, args: Record<string, unknown>): string {
  const reply = answer('POST', '/mcp', new URLSearchParams(), {
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project, epic: 'a-paper', ...args } },
  })
  return ((reply?.body as { result?: { content?: { text?: string }[] } })?.result?.content?.[0]?.text) ?? ''
}
const suggest = (text: string, extra: Record<string, unknown> = {}) => tool('propose_edit', { file: 'main.tex', text, why: 'Because.', ...extra })
type Item = { id: string; text: string; was_text: string; group?: string; asked?: { find: string; replace: string } }
const list = (): Item[] => ((answer('GET', '/api/proposals', new URLSearchParams({ epic: 'a-paper', project }), null)?.body as { proposals: Item[] }).proposals)
const answerOne = (id: string, decision: 'accept' | 'reject') =>
  answer('POST', '/api/proposal', new URLSearchParams({ epic: 'a-paper', project }), { id, decision, seen: seenNow(project, 'a-paper') }, TICKET)

const TYPO = SOURCE.replace('markdup', 'markup')
const BOTH = TYPO.replace('  \\item The second point is longer than the first one.\n', '')

describe('propose_edit with the whole file', () => {
  test('each place that differs is its own suggestion, the removed one shown with what it removes, and nothing is written', () => {
    const said = suggest(BOTH)
    expect(said).toStartWith('Paper compared your text with main.tex as it is: 2 places differ, each filed below, each answered on its own.')
    expect(said.match(/Filed as /g)).toHaveLength(2)
    expect(said.match(/Revision token: /g)).toHaveLength(2)
    expect(said).toContain('Removed:')
    expect(said).toContain('The second point is longer than the first one.')
    expect(list()).toHaveLength(2)
    expect(disk()).toBe(SOURCE)
  })

  test('accepting one place and declining the other changes only that place: nothing around it is lost', () => {
    suggest(BOTH)
    const typo = list().find((one) => one.asked?.find.includes('markdup'))
    const item = list().find((one) => one.asked?.find.includes('\\item The second'))
    expect(typo && item && typo.id !== item.id).toBe(true)
    expect(answerOne(typo!.id, 'accept')?.status).toBe(200)
    expect(answerOne(item!.id, 'reject')?.status).toBe(200)
    expect(disk()).toBe(TYPO)
  })

  test('accepting both makes exactly the file that was suggested', () => {
    suggest(BOTH)
    for (const one of list()) expect(answerOne(one.id, 'accept')?.status).toBe(200)
    expect(disk()).toBe(BOTH)
  })

  test('sending the file again revises: it replaces the filer’s own pending suggestions on that file, and a fragment cannot drop the surroundings', () => {
    suggest(BOTH, { agent: 'a1' })
    const before = list().map((one) => one.id)
    const said = suggest(TYPO, { agent: 'a1' })
    expect(said).toContain(`It replaces your 2 pending suggestions on main.tex (${before.join(', ')}), now withdrawn.`)
    expect(list()).toHaveLength(1)
    expect(answerOne(list()[0]!.id, 'accept')?.status).toBe(200)
    expect(disk()).toBe(TYPO)
    /* Another filer's suggestions are not its to replace. */
    suggest(BOTH, { agent: 'a1' })
    suggest(TYPO.replace('Nothing else', 'Nothing more'), { agent: 'a2' })
    expect(list().length).toBe(2)
  })

  test('with group the places are one change, accepted as one', () => {
    const said = suggest(BOTH, { group: 'g' })
    expect(said).toContain('in group "g"')
    const items = list()
    expect(items.every((one) => one.group === 'g')).toBe(true)
    expect(answerOne(items[0]!.id, 'accept')?.status).toBe(200)
    expect(disk()).toBe(BOTH)
  })

  test('a fix of a broken paper is filed like any change and can be accepted', () => {
    const broken = SOURCE.replace('\\label{sec:how}}', '').replace('  \\item The first point is short.\n', '')
    writeFileSync(main, broken)
    suggest(SOURCE)
    for (const one of list()) expect(answerOne(one.id, 'accept')?.status).toBe(200)
    expect(disk()).toBe(SOURCE)
  })

  test('the file as it is, find with text, an empty file and a NUL are said and file nothing', () => {
    expect(suggest(SOURCE)).toBe('That text is main.tex as it is: nothing differs, so nothing was filed.')
    expect(tool('propose_edit', { file: 'main.tex', text: TYPO, find: 'a', replace: 'b', why: 'x' })).toContain('not both')
    expect(suggest('a\0b')).toContain('NUL')
    writeFileSync(main, '')
    expect(suggest('new')).toContain('is empty')
    expect(list()).toEqual([])
  })
})
