import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildDir, compile, setEngines } from '../compile/build.ts'
import { BUDGET_MS, MAX_CHECKS, checkSaid, checking, checksOn, copied, errorForAgent, forgetChecks } from '../compile/check.ts'
import { known, remember } from '../compile/verdicts.ts'
import { TICKET, answerAt as answer } from '../doors.ts'
import { seenOf } from '../latex/seen.ts'
import type { Check, Proposal } from '../latex/propose.ts'
import { desk, until, type Desk } from './fake-engine.ts'
import { filedAt } from './overlap-kit.ts'

/**
 * Whether the paper compiles with a suggestion in it, before it is accepted (#90).
 *
 * The two mistakes of the issue, as it had them: four suggestions were accepted
 * that cut off a heading's brace and the `\item`s of a list, and nothing said
 * that the paper would not compile with them.
 */
const HEADING = '\\section{Design of the study}'
const CUT = '\\section{Design of the'
const ITEMS = '\\item One point that is made here.\n\\item Another point, with a tpyo in it.'
const NO_ITEMS = 'One point that is made here.\nAnother point, with a tpyo in it.'

let at: Desk
beforeEach(() => {
  at = desk()
})
afterEach(async () => {
  await at.close()
})

const q = () => new URLSearchParams({ epic: at.epic, project: at.project })
const tool = (name: string, args: Record<string, unknown>): string =>
  (answer('POST', '/mcp', new URLSearchParams(), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project: at.project, epic: at.epic, ...args } } })!.body as { result: { content: { text: string }[] } }).result.content[0]!.text
const propose = (find: string, replace: string, extra: Record<string, unknown> = {}) => {
  const said = tool('propose_edit', { file: 'main.tex', find, replace, why: 'w', ...extra })
  return { said, id: /(?:Filed as|Revised) (\S+?)[ .]/.exec(said)?.[1] ?? '', token: /token: (\S+)/.exec(said)?.[1] ?? '' }
}
interface Body {
  ok: boolean
  error?: string
  breaks?: boolean
  changed?: boolean
  said?: string
  proposals: Proposal[]
  together: Check | null
  broke: { n: number; count: number; files: string[]; error: string; more: boolean } | null
}
const list = (): Body => answer('GET', '/api/proposals', q(), null)!.body as unknown as Body
const checkOf = (id: string): Check | undefined => list().proposals.find((p) => p.id === id)?.check
const settled = (id: string) => until(() => { const c = checkOf(id); return c && c.state !== 'checking' && c.state !== 'later' ? c : null })
const decide = (id: string, decision: string, more: Record<string, unknown> = {}) => {
  const reply = answer('POST', '/api/proposal', q(), { id, decision, seen: seenOf(list().proposals, id), ...more }, TICKET)!
  return { status: reply.status, body: reply.body as unknown as Body }
}
const review = (body: Record<string, unknown>) => {
  const reply = answer('POST', '/api/review', q(), body, TICKET)!
  return { status: reply.status, body: reply.body as unknown as Body }
}
const on = () => checksOn({ settle: 5 })
/** Everything in the paper's folder: names, bytes and times. */
const folder = (dir = at.paper): string =>
  readdirSync(dir)
    .sort()
    .map((name) => {
      const path = join(dir, name)
      const is = statSync(path)
      return is.isDirectory() ? `${name}/\n${folder(path)}` : `${name} ${is.mtimeMs} ${readFileSync(path, 'latin1')}`
    })
    .join('\n')

describe('the issue’s case', () => {
  test('a heading whose brace is cut off is said not to compile before it can be accepted, with the first error in words', async () => {
    on()
    const one = propose(HEADING, CUT)
    const check = await settled(one.id)
    expect(check).toEqual({
      state: 'breaks',
      first: 'main.tex, line 3: Paragraph ended before \\@ssect was complete.',
      says: 'The paper compiles now and would not with this change. First error: main.tex, line 3: Paragraph ended before \\@ssect was complete.',
    })
  })

  test('a list that loses its items, likewise; and one that is only reworded compiles', async () => {
    on()
    const cut = propose(ITEMS, NO_ITEMS)
    const fine = propose('said plainly', 'said clearly')
    expect((await settled(cut.id)).says).toContain('perhaps a missing \\item')
    expect(await settled(fine.id)).toEqual({ state: 'ok', says: 'Compiles.' })
  })

  test('accepting it needs a second press, which says so; declining it does not', async () => {
    on()
    const one = propose(HEADING, CUT)
    await settled(one.id)
    const was = at.disk()
    const first = decide(one.id, 'accept')
    expect(first.status).toBe(409)
    expect(first.body).toMatchObject({ ok: false, breaks: true })
    expect(first.body.error).toContain('would not with this change')
    expect(at.disk()).toBe(was)
    expect(list().proposals).toHaveLength(1)
    expect(decide(one.id, 'accept', { anyway: true }).status).toBe(200)
    expect(at.disk()).toContain(CUT)
    const two = propose(ITEMS, NO_ITEMS)
    expect(decide(two.id, 'reject').status).toBe(200)
  })

  test('only a press that says so is the second: anything else in its place is not', async () => {
    on()
    const one = propose(HEADING, CUT)
    await settled(one.id)
    for (const anyway of [false, 'true', 1, {}, null]) expect(decide(one.id, 'accept', { anyway }).status).toBe(409)
    expect(at.disk()).not.toContain(`${CUT}\n`)
  })
})

describe('what it is measured on', () => {
  test('a group is compiled whole: halves that would not compile alone do together, and every place says the same', async () => {
    on()
    const a = propose('\\begin{itemize}', '\\begin{itemize}{', { group: 'g' })
    const b = propose('\\end{itemize}', '}\\end{itemize}', { group: 'g' })
    expect(await settled(a.id)).toEqual({ state: 'ok', says: 'Compiles.' })
    expect(checkOf(b.id)).toEqual({ state: 'ok', says: 'Compiles.' })
  })

  test('several accepted together are compiled together: each alone compiles and both do not', async () => {
    on()
    const a = propose('\\item One', '\\textbullet One')
    const b = propose('\\item Another', '\\textbullet Another')
    expect((await settled(a.id)).state).toBe('ok')
    expect((await settled(b.id)).state).toBe('ok')
    const all = await until(() => (list().together?.state === 'breaks' ? list().together : null))
    expect(all!.says).toContain('would not with all of them')
  }, 15000)

  test('of versions of the same words only the first is in “all of them”', async () => {
    on()
    propose('said plainly', 'said clearly', { agent: 'a' })
    propose('said plainly', 'said {plainly', { agent: 'b' })
    propose('a tpyo', 'a typo')
    await until(() => list().together?.state === 'ok')
  })

  test('nor is one that an earlier one leaves out of date: it would not be written', async () => {
    on()
    /* They touch, and the second quotes what the first changes. Alone, the second does not compile. */
    const first = propose('Design of the study', 'Design of a plan', { agent: 'a' })
    const second = propose('the study}', 'the study{}', { agent: 'b' })
    expect((await settled(first.id)).state).toBe('ok')
    expect((await settled(second.id)).state).toBe('breaks')
    expect(await until(() => list().together?.state === 'ok')).toBe(true)
    expect(decide(first.id, 'accept').status).toBe(200)
    expect(decide(second.id, 'accept', { anyway: true }).status).toBe(409)
    expect(at.disk()).toContain('\\section{Design of a plan}')
  }, 15000)

  test('nor a group whose places would run together: it is not accepted either', async () => {
    const a = propose('words about the study', 'things on the plan', { agent: 'a' })
    const b = propose('about the study', 'about the studyed{', { agent: 'b' })
    propose('a tpyo', 'a typo', { agent: 'c' })
    filedAt(at.project, at.epic, (all) => all.map((p) => (p.id === a.id || p.id === b.id ? { ...p, group: 'g' } : p)))
    on()
    expect((await settled(a.id)).state).toBe('breaks')
    expect(await until(() => list().together?.state === 'ok')).toBe(true)
    expect(decide(a.id, 'accept', { anyway: true }).status).toBe(409)
  }, 15000)

  test('one that is only beside what an earlier one changes, and still whole, is in “all of them”', async () => {
    on()
    const close = propose('the study, said', 'the study}, said', { agent: 'a' })
    const open = propose('words about the study', '{words about the study', { agent: 'b' })
    expect((await settled(close.id)).state).toBe('breaks')
    expect((await settled(open.id)).state).toBe('breaks')
    expect(await until(() => list().together?.state === 'ok')).toBe(true)
    expect(decide(close.id, 'accept', { anyway: true }).status).toBe(200)
    expect(decide(open.id, 'accept', { anyway: true }).status).toBe(200)
    expect(at.disk()).toContain('Some {words about the study}, said plainly.')
  }, 15000)

  test('a chapter main.tex pulls in is checked; a file of another build is not, and is told why', async () => {
    on()
    at.write('submission.tex', '\\documentclass{article}\n\\begin{document}\nThe other one.\n\\end{document}\n')
    const chapter = propose('a wrod in', 'a word} in', { file: 'chapters/results.tex' })
    const other = propose('The other one', 'The other', { file: 'submission.tex' })
    expect((await settled(chapter.id)).state).toBe('breaks')
    const none = checkOf(other.id)!
    expect(none.state).toBe('none')
    expect(none.says).toContain('submission.tex is a file of another build')
  })

  test('a suggestion whose words are no longer there, and a change already in the files, are not checked', async () => {
    on()
    const one = propose('said plainly', 'said clearly')
    await settled(one.id)
    at.write('main.tex', at.disk().replace('said plainly', 'SAID'))
    const now = list().proposals
    expect(now.find((p) => p.id === one.id)!.held).toBeDefined()
    expect(now.every((p) => p.check === undefined)).toBe(true)
  })

  test('what the author typed instead is measured as what would be written, not as the suggestion', async () => {
    on()
    const one = propose(HEADING, CUT)
    await settled(one.id)
    expect(decide(one.id, 'accept', { replaces: { [one.id]: '\\section{Mine}' } }).status).toBe(200)
    expect(at.disk()).toContain('\\section{Mine}')
  })
})

describe('a paper that was broken already', () => {
  test('is said to be, and the suggestion is not blamed: one press', async () => {
    on()
    at.write('main.tex', at.disk().replace('plainly.', 'plainly {.'))
    const one = propose('a tpyo', 'a typo')
    const check = await settled(one.id)
    expect(check.state).toBe('already')
    expect(check.says).toContain('already does not compile, with or without this change')
    expect(check.says).not.toContain('would not')
    expect(decide(one.id, 'accept').status).toBe(200)
    expect(list().broke).toBeNull()
  })

  test('and one that mends it says that', async () => {
    on()
    at.write('main.tex', at.disk().replace(HEADING, CUT))
    list()
    const one = propose(`${CUT}\n`, `${HEADING}\n`)
    const two = propose('a tpyo', 'a typo')
    expect((await settled(two.id)).state).toBe('already')
    expect((await settled(one.id)).state).toBe('fixes')
  })

  test('whether it did before is found out before a suggestion is blamed', () => {
    const no = { ok: false, error: 'E', why: null, ms: 1 } as const
    expect(checkSaid(no, null, 'this change', false, false).state).toBe('later')
    expect(checkSaid(no, { ok: null, error: null, why: 'x', ms: 1 }, 'this change', false, false).state).toBe('already')
    expect(checkSaid(no, { ...no, error: 'BASE' }, 'this change', false, false).says).toContain('BASE')
    expect(checkSaid(no, { ok: true, error: null, why: null, ms: 1 }, 'this change', false, false).state).toBe('breaks')
    expect(checkSaid({ ok: true, error: null, why: null, ms: 1 }, null, 'this change', false, false).state).toBe('ok')
  })
})

describe('the person’s folder', () => {
  test('is not written to, and no engine runs in it; nothing is left behind', async () => {
    on()
    const was = folder()
    const one = propose('a wrod in', 'a word in', { file: 'chapters/results.tex' })
    await settled(one.id)
    expect(folder()).toBe(was)
    expect(at.runs().length).toBeGreaterThan(0)
    for (const where of at.runs()) expect(where.startsWith(at.paper)).toBe(false)
    await until(() => checking() === null)
    const left = join(buildDir(at.paper), 'check')
    expect(existsSync(left) ? readdirSync(left) : []).toEqual([])
    expect(existsSync(join(buildDir(at.paper), 'good', 'main.pdf'))).toBe(false)
  })

  test('the copy holds links to everything but the one file, which is a file of its own', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'paper-copy-')))
    try {
      mkdirSync(join(at.project, 'figures'))
      writeFileSync(join(at.project, 'figures', 'a.pdf'), 'x')
      const copy = copied(at.paper, at.project, join(root, 'tree'), new Map([['chapters/results.tex', Buffer.from('new')]]))
      expect(lstatSync(join(copy, 'main.tex')).isSymbolicLink()).toBe(true)
      expect(lstatSync(join(copy, 'chapters')).isDirectory()).toBe(true)
      expect(lstatSync(join(copy, 'chapters', 'results.tex')).isFile()).toBe(true)
      expect(readFileSync(join(copy, 'chapters', 'results.tex'), 'utf8')).toBe('new')
      expect(at.disk('chapters/results.tex')).toContain('wrod')
      /* Out of the paper's folder, it is where it is. */
      expect(readFileSync(join(copy, '..', '..', '..', 'figures', 'a.pdf'), 'utf8')).toBe('x')
      /* Never written through a link. */
      const bad = join(root, 'bad')
      mkdirSync(bad)
      mkdirSync(join(bad, '.kehikot', 'paper'), { recursive: true })
      symlinkSync(at.paper, join(bad, '.kehikot', 'paper', at.epic))
      expect(() => copied(at.paper, at.project, bad, new Map([['main.tex', Buffer.from('new')]]))).toThrow()
      rmSync(join(at.paper, 'chapters'), { recursive: true })
      const left = join(root, 'left')
      mkdirSync(left)
      symlinkSync(join(at.paper, 'main.tex'), join(left, 'main.tex'))
      expect(() => copied(at.paper, null, left, new Map([['main.tex', Buffer.from('new')]]))).toThrow()
      expect(at.disk()).toContain(HEADING)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('a figure from elsewhere in the project is found from the copy too', async () => {
    on()
    mkdirSync(join(at.project, 'figures'))
    writeFileSync(join(at.project, 'figures', 'plot.pdf'), 'x')
    const there = propose('said plainly', '\\includegraphics{../../../figures/plot.pdf}')
    expect((await settled(there.id)).state).toBe('ok')
  })

  test('a file that was missing and has come is asked about again', async () => {
    on()
    const one = propose('said plainly', '\\includegraphics{../../../late.pdf}')
    expect((await settled(one.id)).state).toBe('breaks')
    writeFileSync(join(at.project, 'late.pdf'), 'x')
    expect((await settled(one.id)).state).toBe('ok')
  })
})

describe('one at a time, behind the person’s own, and free when it is known', () => {
  test('reading the list again compiles nothing, and neither does accepting what was checked', async () => {
    on()
    const one = propose('a tpyo', 'a typo')
    await settled(one.id)
    const n = at.runs().length
    for (let i = 0; i < 5; i++) list()
    await new Promise((done) => setTimeout(done, 80))
    expect(at.runs()).toHaveLength(n)
    expect(decide(one.id, 'accept').status).toBe(200)
    /* The paper is the text that was checked: a broken one after it is known to be the new one’s doing. */
    const two = propose(HEADING, CUT)
    expect((await settled(two.id)).state).toBe('breaks')
    expect(at.runs()).toHaveLength(n + 1)
  })

  test('what the person’s compile found is not found out again', async () => {
    await compile(at.epic, at.project)
    on()
    const one = propose(HEADING, CUT)
    expect((await settled(one.id)).state).toBe('breaks')
    expect(at.runs()).toHaveLength(2)
  })

  test('after a restart the last PDF still says the paper compiled', async () => {
    await compile(at.epic, at.project)
    await forgetChecks()
    on()
    const one = propose(HEADING, CUT)
    expect((await settled(one.id)).state).toBe('breaks')
    expect(at.runs()).toHaveLength(2)
  })

  test('a check is stopped when the text it is of is not wanted any more, and the new one is checked', async () => {
    on()
    const slow = propose('said plainly', 'said SLOWLY')
    list()
    await until(() => checking())
    const was = checking()
    at.write('main.tex', at.disk().replace('a tpyo', 'a typo'))
    list()
    await until(() => checking() !== was, 1500)
    expect(known(was!)).toBeNull()
    expect(decide(slow.id, 'reject').status).toBe(200)
    list()
    await until(() => checking() === null, 2000)
  })

  test('one whose paper moved while it ran says nothing, though nobody asked again', async () => {
    on()
    propose('said plainly', 'said SLOWLY')
    list()
    const was = await until(() => checking())
    at.write('main.tex', at.disk().replace('a tpyo', 'a {typo'))
    await until(() => checking() === null)
    expect(known(was)).toBeNull()
  })

  test('none begins while the person’s own is running', async () => {
    at.write('main.tex', at.disk().replace('Some words', 'SLOW words'))
    on()
    const own = compile(at.epic, at.project)
    propose('a tpyo', 'a typo')
    list()
    await new Promise((done) => setTimeout(done, 400))
    expect(checking()).toBeNull()
    await own
    await until(() => checking())
  }, 10000)

  test('one that is running is stopped at once when the person’s own begins', async () => {
    checksOn({ settle: 300 })
    propose('said plainly', 'said SLOWLY')
    list()
    await until(() => checking())
    await compile(at.epic, at.project)
    expect(checking()).toBeNull()
  })

  test('the person’s compile goes first: a check in flight makes way, and is made after', async () => {
    on()
    const one = propose('said plainly', 'said SLOWLY')
    list()
    await until(() => checking())
    const started = Date.now()
    await compile(at.epic, at.project)
    expect(Date.now() - started).toBeLessThan(3000)
    expect(checkOf(one.id)!.state).not.toBe('ok')
    expect((await settled(one.id)).state).toBe('ok')
  }, 15000)

  test('never two at once', async () => {
    on()
    at.hold()
    const ids = ['said plainly', 'a tpyo', 'One point', 'Another point'].map((find, i) => propose(find, `${find}${i}`).id)
    let most = 0
    const runsNow = () => Number(execFileSync('/bin/sh', ['-c', `ls ${JSON.stringify(join(buildDir(at.paper), 'check'))} 2>/dev/null | wc -l`]).toString().trim())
    /* While the first does not finish, and is asked after again and again, no other is begun. */
    await until(() => at.runs().length > 0)
    for (let i = 0; i < 20; i++) {
      list()
      await new Promise((done) => setTimeout(done, 15))
    }
    expect(at.runs()).toHaveLength(1)
    at.letGo()
    await until(() => { most = Math.max(most, runsNow()); return ids.every((id) => checkOf(id)?.state === 'ok') && list().together?.state === 'ok' && checking() === null })
    expect(most).toBeLessThanOrEqual(1)
    /* Four, and all of them together, which is the last to be known; the paper as it is was not needed. */
    expect(at.runs()).toHaveLength(5)
  })

  test('many at once: so many are checked, and the rest say in words that they are not yet', async () => {
    on()
    const words = Array.from({ length: MAX_CHECKS + 3 }, (_, i) => `word${String.fromCharCode(97 + i)}`)
    at.write('main.tex', at.disk().replace('Some words', words.join(' ')))
    list()
    const ids = words.map((word) => propose(word, `${word}x`).id)
    await until(() => ids.slice(0, MAX_CHECKS).every((id) => checkOf(id)?.state === 'ok'), 20000)
    await new Promise((done) => setTimeout(done, 100))
    expect(at.runs()).toHaveLength(MAX_CHECKS)
    const last = checkOf(ids.at(-1)!)!
    expect(last.state).toBe('later')
    expect(last.says).toStartWith('Not checked yet')
    expect(last.says).toContain('once some of it is answered')
    /* Accepting one that is not known is not held up. */
    expect(decide(ids.at(-1)!, 'accept').status).toBe(200)
  }, 30000)

  test('whether the paper compiles as it is is found out whatever was spent, so that the last one checked is not left unsaid', async () => {
    on()
    const words = Array.from({ length: MAX_CHECKS - 1 }, (_, i) => `word${String.fromCharCode(97 + i)}`)
    at.write('main.tex', at.disk().replace('Some words', words.join(' ')))
    list()
    for (const word of words) propose(word, `${word}x`)
    const last = propose('a wrod in', 'a word} in', { file: 'chapters/results.tex' })
    expect((await settled(last.id)).state).toBe('breaks')
  }, 30000)

  test('the time they may take together is bounded', () => {
    expect(BUDGET_MS).toBeLessThanOrEqual(180_000)
  })

  test('nothing is compiled until a server says so', async () => {
    const one = propose('a tpyo', 'a typo')
    list()
    await new Promise((done) => setTimeout(done, 60))
    expect(at.runs()).toEqual([])
    expect(checkOf(one.id)).toBeUndefined()
    expect(one.said).not.toContain('compiles')
  })

  test('a module that only imports it checks nothing', () => {
    const said = execFileSync(process.execPath, ['-e', `const { checksAreOn } = await import(${JSON.stringify(join(import.meta.dirname, '..', 'compile', 'check.ts'))}); console.log(checksAreOn())`], { cwd: at.project, env: { ...process.env } }).toString()
    expect(said.trim()).toBe('false')
  })

  test('both servers do', () => {
    for (const file of ['serve.ts', 'vite.config.ts']) expect(readFileSync(join(import.meta.dirname, '..', file), 'utf8')).toContain('checksOn()')
  })
})

describe('where it cannot be told', () => {
  test('no LaTeX', () => {
    setEngines([])
    try {
      on()
      const one = propose(HEADING, CUT)
      expect(checkOf(one.id)).toEqual({ state: 'none', says: 'Not checked (no LaTeX).' })
      expect(one.said).toContain('Not checked (no LaTeX).')
      expect(decide(one.id, 'accept').status).toBe(200)
    } finally {
      setEngines(null)
    }
  })

  test('an engine the paper asks for and this machine has not', () => {
    on()
    at.write('main.tex', `% !TEX program = nosuchtex\n${at.disk()}`)
    list()
    const one = propose(HEADING, CUT)
    expect(checkOf(one.id)!.says).toContain('Not checked whether it compiles: main.tex asks for “nosuchtex”')
  })

  test('a package that could not be fetched is not the suggestion’s doing', async () => {
    on()
    const one = propose('said plainly', 'OFFLINE')
    const check = await settled(one.id)
    expect(check.state).toBe('none')
    expect(check.says).toContain('could not be fetched')
    expect(decide(one.id, 'accept').status).toBe(200)
  })

  test('a folder with too much in it to copy', async () => {
    on()
    const many = join(at.paper, 'data')
    mkdirSync(many)
    for (let i = 0; i < 4001; i++) writeFileSync(join(many, `f${i}`), '')
    const one = propose(HEADING, CUT)
    expect(checkOf(one.id)!.says).toContain('too many files')
  })
})

describe('after an accept that stopped the paper compiling', () => {
  const broken = async (more: Record<string, unknown> = {}) => {
    await compile(at.epic, at.project)
    const one = propose(HEADING, CUT)
    const was = at.disk()
    expect(decide(one.id, 'accept', { anyway: true, ...more }).status).toBe(200)
    await compile(at.epic, at.project)
    return { one, was }
  }

  for (const git of [false, true]) {
    test(`the last accepted change is offered back, and taking it back is exact (${git ? 'in git' : 'without git'})`, async () => {
      const run = (...args: string[]) => execFileSync('git', args, { cwd: at.project, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 's', GIT_AUTHOR_EMAIL: 's@example.invalid', GIT_COMMITTER_NAME: 's', GIT_COMMITTER_EMAIL: 's@example.invalid' } }).toString()
      if (git) {
        run('init', '-q')
        run('add', '-A')
        run('commit', '-q', '-m', 'seed')
      }
      /* Bytes no text is: put back as they were. */
      const { one, was } = await (async () => {
        const main = join(at.paper, 'main.tex')
        writeFileSync(main, Buffer.concat([readFileSync(main), Buffer.from([0x25, 0xe4, 0x0a])]))
        if (git) run('add', '-A')
        list()
        return broken()
      })()
      const bytes = Buffer.from(readFileSync(join(at.paper, 'main.tex')))
      expect(list().broke).toMatchObject({ count: 1, files: ['main.tex'], more: false, error: 'main.tex, line 3: Paragraph ended before \\@ssect was complete.' })
      const index = git ? run('diff', '--cached', '--name-only') : ''
      const done = review({ action: 'undo', n: list().broke!.n })
      expect(done.status).toBe(200)
      expect(done.body.said).toContain('cancelled')
      expect(at.disk()).toBe(was)
      expect(readFileSync(join(at.paper, 'main.tex')).includes(0xe4)).toBe(true)
      expect(bytes.length).toBeLessThan(readFileSync(join(at.paper, 'main.tex')).length)
      expect(list().broke).toBeNull()
      /* Nothing is left to review, and nothing to cancel twice. */
      expect(list().proposals).toEqual([])
      expect((list() as unknown as { accepted: unknown[] }).accepted).toEqual([])
      if (git) {
        expect(index).toContain('main.tex')
        expect(run('show', ':.kehikot/paper/a-paper/main.tex')).toContain(HEADING)
      }
      expect(tool('list_proposals', {})).toMatch(new RegExp(`${one.id}.*taken back by the author`))
      expect(review({ action: 'undo', n: 1 }).status).toBe(409)
    })
  }

  test('not when the paper was broken already', async () => {
    at.write('main.tex', at.disk().replace('plainly.', 'plainly {.'))
    await broken()
    expect(list().broke).toBeNull()
  })

  test('not when it compiles', async () => {
    await compile(at.epic, at.project)
    const one = propose('a tpyo', 'a typo')
    decide(one.id, 'accept')
    await compile(at.epic, at.project)
    expect(list().broke).toBeNull()
  })

  test('refused once the file has moved on, and nothing is written', async () => {
    await broken()
    const { n } = list().broke!
    at.write('main.tex', `${at.disk()}% more\n`)
    const now = at.disk()
    const done = review({ action: 'undo', n })
    expect(done.status).toBe(409)
    expect(done.body.error).toContain('has changed since')
    expect(at.disk()).toBe(now)
    expect(list().broke).toBeNull()
  })

  test('only the last one, by its number', async () => {
    await broken()
    const { n } = list().broke!
    for (const wrong of [n + 1, n - 1, 0, NaN]) expect(review({ action: 'undo', n: wrong }).status).toBe(409)
  })

  test('another file changing meanwhile does not lose the offer', async () => {
    await broken()
    at.write('chapters/results.tex', 'Other words.\n')
    await compile(at.epic, at.project)
    expect(list().broke).not.toBeNull()
  })

  test('one accepted after the one that broke it: said, and taken back one at a time', async () => {
    await broken()
    const two = propose('a tpyo', 'a typo')
    decide(two.id, 'accept')
    await compile(at.epic, at.project)
    const first = list().broke!
    expect(first.more).toBe(true)
    expect(review({ action: 'undo', n: first.n }).status).toBe(200)
    expect(at.disk()).toContain('a tpyo')
    const second = list().broke!
    expect(second.more).toBe(false)
    review({ action: 'undo', n: second.n })
    expect(at.disk()).toContain(HEADING)
  })

  test('all accepted with one press are taken back with one, across files', async () => {
    const was = [at.disk(), at.disk('chapters/results.tex')]
    await compile(at.epic, at.project)
    const a = propose('a wrod', 'a word', { file: 'chapters/results.tex' })
    const b = propose('said plainly', 'said clearly')
    /* With it the paper does not name its chapter any more. */
    const c = propose(HEADING, CUT)
    for (const one of [a, b, c]) expect(decide(one.id, 'accept', { anyway: true, batch: 'x' }).body).toMatchObject({ ok: true })
    await compile(at.epic, at.project)
    expect(list().broke).toMatchObject({ count: 3 })
    review({ action: 'undo', n: list().broke!.n })
    expect([at.disk(), at.disk('chapters/results.tex')]).toEqual(was)
  })

  test('whether it compiled before is found out when nobody knew', async () => {
    on()
    const one = propose(HEADING, CUT)
    decide(one.id, 'accept', { anyway: true })
    expect((await until(() => list().broke)).count).toBe(1)
  })

  test('a write needs the ticket', async () => {
    await broken()
    expect(answer('POST', '/api/review', q(), { action: 'undo', n: list().broke!.n }, 'x')!.status).toBe(403)
  })
})

describe('an agent', () => {
  test('is told what is known, and never waits', async () => {
    on()
    const one = propose(HEADING, CUT)
    expect(one.said).toContain('is being found out')
    expect(tool('list_proposals', {})).toContain('compiles: not known yet')
    await settled(one.id)
    expect(tool('list_proposals', {})).toContain('compiles: no, and without it the paper does: "main.tex, line 3: A paragraph ended before a command was complete: a brace may be missing."')
    /* Withdrawn and said again: the same text, so it is known. */
    tool('withdraw_edit', { id: one.id, token: one.token })
    const again = propose(HEADING, CUT)
    expect(again.said).toContain('The paper with it compiles: no, and without it the paper does: "main.tex, line 3')
    const better = tool('revise_edit', { id: again.id, token: again.token, replace: '\\section{Design}', deletes: true })
    expect(better).toContain('is being found out')
    await settled(again.id)
    expect(tool('list_proposals', {})).toContain('compiles: yes')
  })

  test('is told LaTeX’s own words and nothing an error was made to say; the person sees it whole', () => {
    expect(errorForAgent('chapters/a.tex, line 12: Undefined control sequence.')).toBe('chapters/a.tex, line 12: Undefined control sequence.')
    expect(errorForAgent('File ended while scanning use of \\@xdblarg')).toContain('a brace may be missing')
    expect(errorForAgent("main.tex, line 7: LaTeX Error: Something's wrong--perhaps a missing \\item.")).toContain('A list without \\item')
    for (const secret of ['main.tex, line 4: TOKEN=abc', 'main.tex, line 4: Undefined control sequence. TOKEN=abc', 'Package x Error: TOKEN=abc', 'LaTeX Error: TOKEN=abc', 'LaTeX Error: File `abc\' not found', 'Missing abc inserted', 'Paragraph ended before \\abc was complete', 'TOKEN=abc: Undefined control sequence x']) {
      expect(errorForAgent(secret)).not.toContain('abc')
    }
    expect(errorForAgent('main.tex, line 4: TOKEN=abc')).toBe('main.tex, line 4: an error the person sees in full.')
  })

  test('the engine’s words are text: one line, bounded, quoted', () => {
    const said = checkSaid({ ok: false, error: `a\n"b"\u202e${'x'.repeat(900)}`, why: null, ms: 1 }, { ok: true, error: null, why: null, ms: 1 }, 'this change', false, false).says
    expect(said).not.toMatch(/[\n\u202e]/)
    expect(said.length).toBeLessThan(400)
  })

  test('no tool accepts one anyway, or takes one back', () => {
    const tools = (answer('POST', '/mcp', new URLSearchParams(), { jsonrpc: '2.0', id: 1, method: 'tools/list' })!.body as { result: { tools: { name: string; inputSchema: unknown }[] } }).result.tools
    expect(tools.map((t) => t.name).sort()).toEqual(['explain_change', 'list_papers', 'list_proposals', 'list_sections', 'propose_edit', 'read_paper', 'read_source', 'revise_edit', 'withdraw_edit'])
    expect(JSON.stringify(tools.map((t) => t.inputSchema))).not.toContain('anyway')
  })
})

test('a verdict is kept by the text it is of', () => {
  remember('k', { ok: true, error: null, why: null, ms: 1 })
  expect(known('k')!.ok).toBe(true)
  expect(known('other')).toBeNull()
  /* What could not be told is tried again after a while. */
  remember('n', { ok: null, error: null, why: 'x', ms: 1 })
  expect(known('n')).not.toBeNull()
  expect(known('n', Date.now() + 11 * 60_000)).toBeNull()
})
