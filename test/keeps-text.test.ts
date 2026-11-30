import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TICKET, answerAt as answer } from '../doors.ts'
import { lostBetween } from '../latex/kept.ts'
import { forgetAllProposals, restartProposals } from '../proposals.ts'
import { seenNow } from './seen-now.ts'

/**
 * A suggestion's `replace` takes the place of the WHOLE `find`, and what is
 * shown of one is only the words that differ. An agent that took those words for
 * the suggestion and revised it with just them deleted the rest of its passage,
 * and nothing said so (#90). Each passage below is one of the shapes it happened to.
 */
const SOURCE = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\section{How a markdup is built \\label{sec:how}}',
  '',
  'The editor keeps a script. It holds the lines a person says, and the',
  'lines are in order. The other half keeps the rest of the sentence.',
  '',
  '\\begin{itemize}',
  '  \\item The first point is short.',
  '  \\item The second point is longer than the first one.',
  '\\end{itemize}',
  '',
  '\\begin{tabular}{ll}',
  'Name & Use \\\\',
  'script & what is said \\\\',
  'cue & what is shwon \\\\',
  '\\end{tabular}',
  '',
  'Costs rise by 5\\% a year. % a note to self',
  'Nothing else changes.',
  '\\end{document}',
  '',
].join('\n')

let root = ''
let project = ''
let main = ''

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kehikko-paper-keeps-')))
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
function propose(find: string, replace: string, extra: Record<string, unknown> = {}) {
  const said = tool('propose_edit', { file: 'main.tex', find, replace, why: 'Because.', ...extra })
  return { said, id: said.match(/(?:Filed as|^Revised) (\S+?)[ .]/)?.[1] ?? '', token: said.match(/Revision token: (\S+)/)?.[1] ?? '' }
}
type Item = { id: string; text: string; was_text: string; revisions?: number; asked?: { find: string; replace: string } }
const list = (): Item[] =>
  ((answer('GET', '/api/proposals', new URLSearchParams({ epic: 'a-paper', project }), null)?.body as { proposals: Item[] }).proposals)
const accept = (id: string) =>
  answer('POST', '/api/proposal', new URLSearchParams({ epic: 'a-paper', project }), { id, decision: 'accept', seen: seenNow(project, 'a-paper') }, TICKET)

/** One passage, the suggestion made about it, and the fragment an agent sent as its revision. */
const SHAPES = [
  {
    name: 'a heading loses its start, its label and its brace',
    find: '\\section{How a markdup is built \\label{sec:how}}',
    replace: '\\section{How a markup is built \\label{sec:how}}',
    fragment: 'mark-up',
    kept: '\\label{sec:how}',
  },
  {
    name: 'a list loses an \\item',
    find: '  \\item The first point is short.\n  \\item The second point is longer than the first one.',
    replace: '  \\item The first point is short.\n  \\item The second point is longer.',
    fragment: 'The second point is the longer.',
    kept: '\\item The first point is short.',
  },
  {
    name: 'a paragraph loses a sentence',
    find: 'It holds the lines a person says, and the\nlines are in order. The other half keeps the rest of the sentence.',
    replace: 'It holds the lines a person says aloud, and the\nlines are in order. The other half keeps the rest of the sentence.',
    fragment: 'It holds the lines a person says out loud, and they are in order.',
    kept: 'The other half keeps the rest of the sentence.',
  },
  {
    name: 'a table loses a row',
    find: 'script & what is said \\\\\ncue & what is shwon \\\\',
    replace: 'script & what is said \\\\\ncue & what is shown \\\\',
    fragment: 'cue & what is displayed \\\\',
    kept: 'script & what is said \\\\',
  },
  {
    name: 'a fragment longer than what it drops is still a fragment',
    find: 'It holds the lines',
    replace: 'It always holds every one of the lines',
    fragment: 'without any exception at all keeps each single one of',
    kept: 'It holds',
  },
] as const

describe('revising a suggestion with only the words that differ', () => {
  for (const shape of SHAPES) {
    test(`${shape.name}: refused, nothing changes, and accepting keeps the surroundings`, () => {
      const one = propose(shape.find, shape.replace)
      const said = tool('revise_edit', { id: one.id, token: one.token, replace: shape.fragment })
      expect(said).toStartWith('Not revised.')
      expect(said).toContain('deletes: true')
      /* The refusal carries the whole pair, so the next call can be right. */
      expect(said).toContain(JSON.stringify(shape.find))
      expect(said).toContain(JSON.stringify(shape.replace))
      expect(list()[0]!.asked).toEqual({ find: shape.find, replace: shape.replace })
      expect(list()[0]!.revisions).toBeUndefined()
      expect(accept(one.id)?.status).toBe(200)
      expect(disk()).toBe(SOURCE.replace(shape.find, () => shape.replace))
      if (shape.name !== SHAPES[4].name) expect(disk()).toContain(shape.kept)
    })

    test(`${shape.name}: with deletes: true it is what was asked, and the answer says what goes`, () => {
      const one = propose(shape.find, shape.replace)
      const said = tool('revise_edit', { id: one.id, token: one.token, replace: shape.fragment, deletes: true })
      expect(said).toStartWith(`Revised ${one.id} (revision 1)`)
      expect(said).toContain('also deletes')
      expect(accept(one.id)?.status).toBe(200)
      expect(disk()).toBe(SOURCE.replace(shape.find, () => shape.fragment))
    })
  }

  test('a closing brace that an inner one seems to stand for is still missed', () => {
    const one = propose('markdup is built \\label{sec:how}}', 'markup is built \\label{sec:how}}')
    const said = tool('revise_edit', { id: one.id, token: one.token, replace: '\\emph{markup} is built \\label{sec:how}' })
    expect(said).toStartWith('Not revised.')
    expect(said).toContain('brace')
  })

  test('losing only a blank line, or the end of a comment, is losing text', () => {
    const para = propose('lines are in order. The other half keeps the rest of the sentence.\n\n\\begin{itemize}', 'lines are in order. The other half holds the rest of the sentence.\n\n\\begin{itemize}')
    expect(tool('revise_edit', { id: para.id, token: para.token, replace: 'lines are in order. The other half holds the rest of the sentence.\n\\begin{itemize}' })).toStartWith('Not revised.')
    const note = propose('a year. % a note to self\nNothing else changes.', 'a year. % a note to self\nNothing more changes.')
    expect(tool('revise_edit', { id: note.id, token: note.token, replace: 'a year. % a note to self Nothing more changes.' })).toStartWith('Not revised.')
  })

  test('the same in a file with Windows line endings: a blank line is not white space', () => {
    writeFileSync(main, SOURCE.replace(/\n/g, '\r\n'))
    const one = propose('rest of the sentence.\r\n\r\n\\begin{itemize}', 'end of the sentence.\r\n\r\n\\begin{itemize}')
    expect(tool('revise_edit', { id: one.id, token: one.token, replace: 'end of the sentence.\r\n\\begin{itemize}' })).toStartWith('Not revised.')
  })

  test('a passage far too long to line up is still held to what was kept', () => {
    const long = Array.from({ length: 9000 }, (_, n) => `word${n}`).join(' ')
    writeFileSync(main, SOURCE.replace('Nothing else changes.', long))
    const one = propose(long, Array.from({ length: 9000 }, (_, n) => (n % 2 ? `word${n}` : `other${n}`)).join(' '))
    const said = tool('revise_edit', { id: one.id, token: one.token, replace: Array.from({ length: 8000 }, (_, n) => (n % 2 ? `word${n}` : `else${n}`)).join(' ') })
    expect(said).toStartWith('Not revised.')
    expect(said).toContain('word8999')
  })

  test('the whole passage with other new words, re-wrapped lines, or more added, needs no flag', () => {
    const shape = SHAPES[2]
    const one = propose(shape.find, shape.replace)
    for (const replace of [
      shape.replace.replace('aloud', 'out loud'),
      shape.replace.replace('aloud', 'out loud').replace('the\nlines', 'the lines').replace('half keeps', 'half\nkeeps'),
      `${shape.replace} And one more.`,
      shape.find.replace('holds', 'always holds'),
    ]) {
      expect(tool('revise_edit', { id: one.id, token: one.token, replace })).toStartWith(`Revised ${one.id}`)
    }
  })

  test('a new reason alone is never held up, and the answer still shows the change', () => {
    const shape = SHAPES[0]
    const one = propose(shape.find, shape.replace)
    const said = tool('revise_edit', { id: one.id, token: one.token, why: 'Clearer.' })
    expect(said).toStartWith(`Revised ${one.id}`)
    expect(said).toContain(`- ${shape.find}`)
    expect(said).toContain(`+ ${shape.replace}`)
  })

  test('it holds across a restart: what was kept is read from the machine', () => {
    const shape = SHAPES[3]
    const one = propose(shape.find, shape.replace)
    restartProposals()
    expect(tool('revise_edit', { id: one.id, token: one.token, replace: shape.fragment })).toStartWith('Not revised.')
  })

  test('each revision is measured against the one before it', () => {
    const shape = SHAPES[3]
    const one = propose(shape.find, shape.replace)
    tool('revise_edit', { id: one.id, token: one.token, replace: 'cue & what is shown \\\\', deletes: true })
    /* The row it dropped is not kept any more; the one left is. */
    expect(tool('revise_edit', { id: one.id, token: one.token, replace: 'cue & what is displayed \\\\' })).toStartWith('Revised')
    expect(tool('revise_edit', { id: one.id, token: one.token, replace: 'displayed' })).toStartWith('Not revised.')
  })
})

describe('an agent with only propose_edit', () => {
  test('saying it again with a fragment is refused, with nothing filed; with deletes: true it is taken', () => {
    const shape = SHAPES[1]
    const one = propose(shape.find, shape.replace)
    const again = propose(shape.find, '  \\item The second point is longer.')
    expect(again.said).toStartWith('Not revised.')
    expect(again.said).not.toContain('Revision token')
    expect(list()).toHaveLength(1)
    expect(list()[0]!.asked!.replace).toBe(shape.replace)
    const meant = propose(shape.find, '  \\item The second point is longer.', { deletes: true })
    expect(meant.said).toStartWith(`Revised ${one.id}`)
    expect(meant.said).toContain('also deletes')
  })

  test('a wider quote that drops what the first kept is refused too', () => {
    propose('The first point is short.', 'The first point is brief.')
    const wider = propose('  \\item The first point is short.\n  \\item The second point is longer than the first one.', '  \\item The first point is brief.')
    expect(wider.said).toStartWith('Not revised.')
  })

  test('putting other words in their place is not a deletion', () => {
    const one = propose('It holds the lines a person says', 'It keeps the lines a person says')
    expect(propose('It holds the lines a person says', 'It keeps the lines a speaker says').said).toStartWith(`Revised ${one.id}`)
  })

  test('one that covers several of its own earlier ones is measured against all of them', () => {
    const a = propose('The first point', 'The opening point')
    propose('is short', 'is brief')
    expect(propose('The first point is short', 'The opening point is brief').said).toStartWith(`Revised ${a.id}`)
    expect(list()).toHaveLength(1)
  })
})

describe('saying it again, more closely', () => {
  test('two earlier deletions taken together in one are no new deletion', () => {
    const a = propose('It holds the lines', 'It holds lines')
    propose('a person says, and', 'a person, and')
    expect(propose('It holds the lines a person says, and', 'It holds lines a person, and').said).toStartWith(`Revised ${a.id}`)
    expect(list()).toHaveLength(1)
  })

  test('a narrower quote inside the first is measured over the whole of the first', () => {
    const a = propose('The first point is short.', 'The opening point is brief.')
    expect(propose('point is short.', '.').said).toStartWith('Not revised.')
    expect(propose('point is short.', 'point is terse.').said).toStartWith(`Revised ${a.id}`)
  })

  test('a narrower quote that only repeats the first one’s deletion takes nothing more', () => {
    const a = propose('The first point is short.', 'The first.')
    expect(propose('point is short.', '.').said).toStartWith(`Revised ${a.id}`)
  })

  test('words dropped with nothing in their place are a deletion, without any markup among them', () => {
    propose('It holds the lines a person says', 'It keeps the lines a person says')
    expect(propose('It holds the lines a person says', 'It keeps the lines').said).toStartWith('Not revised.')
  })

  test('markup that went is a deletion however many words came', () => {
    propose('\\section{How a markdup is built \\label{sec:how}}', '\\section{How a markup is built \\label{sec:how}}')
    const again = propose('\\section{How a markdup is built \\label{sec:how}}', '\\section{How a markup is built with quite a few more words right here at the end}')
    expect(again.said).toStartWith('Not revised.')
    expect(again.said).toContain('label{sec:how}')
  })

  test('the paper’s own words are kept before any of the agent’s, and the agent’s may go', () => {
    expect(lostBetween('a b', 'x y z a b', 'a b x y z')).toBeNull()
    expect(lostBetween('It holds the lines', 'It really always holds the lines', 'It keeps the lines')).toEqual({ text: ['holds'], shrinks: false, braces: false })
  })
})

describe('what an agent is told', () => {
  test('propose_edit answers with the resulting change, removed lines and words in it', () => {
    const { said } = propose('The other half keeps the rest', 'The rest')
    expect(said).toContain('- lines are in order. The other half keeps the rest of the sentence.')
    expect(said).toContain('+ lines are in order. The rest of the sentence.')
    expect(said).toMatch(/Removed: .*other half keeps/)
    const added = propose('Nothing else changes.', 'Nothing else changes. Ever.').said
    expect(added).toContain('Removed: nothing')
  })

  test('only the lines that change are in it, each side of a far-apart pair', () => {
    const { said } = propose(
      'script & what is said \\\\\ncue & what is shwon \\\\\n\\end{tabular}\n\nCosts rise',
      'script & what is told \\\\\ncue & what is shwon \\\\\n\\end{tabular}\n\nCosts fall',
    )
    expect(said).toContain('- script & what is said \\\\\n+ script & what is told \\\\')
    expect(said).toContain('- Costs rise by 5')
    expect(said).not.toContain('- cue')
  })

  test('list_proposals prints the whole stored find and replace, exactly, under its line', () => {
    const shape = SHAPES[0]
    const one = propose(shape.find, shape.replace)
    const lines = tool('list_proposals', {}).split('\n')
    const at = lines.findIndex((l) => l.startsWith(one.id))
    expect(JSON.parse(lines[at + 1]!.replace(/^\s*find: /, ''))).toBe(shape.find)
    expect(JSON.parse(lines[at + 2]!.replace(/^\s*replace: /, ''))).toBe(shape.replace)
  })

  test('the tool texts say that replace takes the place of the whole find', () => {
    const reply = answer('POST', '/mcp', new URLSearchParams(), { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const tools = (reply?.body as { result: { tools: { name: string; description: string; inputSchema: { properties: Record<string, { description: string }> } }[] } }).result.tools
    const of = (name: string) => tools.find((t) => t.name === name)!
    expect(of('revise_edit').description).toContain('WHOLE')
    expect(of('revise_edit').inputSchema.properties.replace!.description).toContain('whole')
    expect(of('revise_edit').inputSchema.properties.deletes!.description).toContain('true')
    expect(of('propose_edit').inputSchema.properties.deletes!.description).toContain('true')
    expect(of('list_proposals').description).toContain('in full')
  })
})
