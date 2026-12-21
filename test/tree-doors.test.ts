import { journey } from '../behaviour/journey.ts'
import { afterAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { DOCUMENT_PROPOSALS, documentRoot, type SpaceNode } from 'kehikot-module-protocol'

import { answerAt as answer, MANIFEST } from '../doors.ts'
import { commitPaper } from '../git.ts'
import { spaceNarrowed } from '../src/focus.ts'
import { packageSaid } from '../src/lib/files.ts'
import { filesOfSpace } from '../src/lib/tree-paper.ts'
import { driverText } from '../compile/tree.ts'
import { moveIntoTree } from '../move.ts'
import { PROJECT_PAPER, paperAt, readPaper, startPaper, writesPaper } from '../store.ts'
import { knowTree } from '../tree.ts'

/**
 * The doors and the page of the one paper on the tree: the tools take a space and narrow to its subtree at
 * any depth, a suggestion that loads a package in a section is told where packages go, a space's section is
 * started in its own folder, and the one descriptor at Root names the paper from `.kehikot/`.
 */

const home = realpathSync(mkdtempSync(join(tmpdir(), 'paper-tree-doors-')))
afterAll(() => rmSync(home, { recursive: true, force: true }))

const TREE: SpaceNode[] = [
  { id: 'auth', name: 'Auth', children: [{ id: 'login', name: 'Login', children: [{ id: 'otp', name: 'Codes', children: [] }] }] },
  { id: 'billing', name: 'Billing', children: [] },
]
function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const folderOf = (project: string, ids: string[]) => join(project, '.kehikot', ...ids.flatMap((id) => ['spaces', id]))
const paperOf = (project: string, ids: string[]) => join(folderOf(project, ids), 'modules', 'paper')

function onTree(name: string): string {
  const project = join(home, name)
  put(join(project, '.kehikot', 'modules', 'host', 'space.json'), '{}')
  for (const ids of [['auth'], ['auth', 'login'], ['auth', 'login', 'otp'], ['billing']]) mkdirSync(folderOf(project, ids), { recursive: true })
  knowTree(project, { tree: TREE, holds: [] })
  return project
}

const project = onTree('doors')
put(join(paperOf(project, []), 'frame.tex'), '\\documentclass{article}\n\\begin{document}\n\\end{document}\n')
put(join(paperOf(project, []), 'section.tex'), 'Root words.\n')
put(join(paperOf(project, ['auth']), 'section.tex'), 'Auth words.\n')
put(join(paperOf(project, ['auth', 'login']), 'section.tex'), 'Login words.\n')
put(join(paperOf(project, ['auth', 'login', 'otp']), 'section.tex'), 'Codes words.\n')
put(join(paperOf(project, ['billing']), 'section.tex'), 'Billing words.\n')

const tool = (name: string, args: Record<string, unknown>): string =>
  (answer('POST', '/mcp', new URLSearchParams(), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project, epic: PROJECT_PAPER, ...args } } })!.body as { result: { content: { text: string }[] } }).result.content[0]!.text

describe('the tools on the tree', () => {
  journey('UC-PAPER-19',
    ["Given Root includes several spaces", async () => {
      const all = tool('read_paper', {})
      for (const words of ['Root words', 'Auth words', 'Codes words', 'Billing words']) expect(all).toContain(words)
    }],
    ["When the agent requests the Auth space", async () => {
      const auth = tool('read_paper', { space: ['auth'] })
      return auth
    }],
    ["Then the reply includes descendants and excludes siblings and ancestors", async (auth) => {
      expect(auth).toContain('Auth words')
      expect(auth).toContain('Codes words')
      expect(auth).not.toContain('Billing words')
      expect(auth).not.toContain('Root words')
      const codes = tool('read_paper', { space: ['auth', 'login', 'otp'] })
      expect(codes).toContain('Codes words')
      expect(codes).not.toContain('Login words')
    }],
  )

  test('list_sections names each space’s heading by its path in the project, narrowed the same way', () => {
    const sections = JSON.parse(tool('list_sections', { space: ['auth', 'login'] })) as { path: string; title: string; level: number }[]
    expect(sections.map((one) => [one.path, one.title, one.level])).toEqual([
      ['.kehikot/spaces/auth/spaces/login/modules/paper/section.tex', 'Login', 3],
      ['.kehikot/spaces/auth/spaces/login/spaces/otp/modules/paper/section.tex', 'Codes', 4],
    ])
  })

  test('read_source opens the frame when no file is said', () => {
    expect(tool('read_source', {})).toContain('\\documentclass{article}')
  })

  test('a suggestion that loads a package in a section is told the package belongs in the frame', () => {
    const said = tool('propose_edit', { file: 'spaces/auth/modules/paper/section.tex', find: 'Auth words.', replace: '\\usepackage{tikz}\nAuth words.', why: 'w' })
    expect(said).toContain('belongs in modules/paper/frame.tex')
    expect(packageSaid({ files: ['modules/paper/frame.tex'] }, 'modules/paper/frame.tex', '', '\\usepackage{x}')).toBeNull()
    expect(packageSaid({ files: ['main.tex'] }, 'chapters/a.tex', '% \\usepackage{x}', '\\usepackage{x}')).toContain('chapters/a.tex')
  })
})

describe('the page’s narrowing', () => {
  test('a space shows its own section and every one under it; Root shows all', () => {
    const paper = readPaper(PROJECT_PAPER, project)!
    expect(filesOfSpace(paper.files, ['auth', 'login'])).toEqual([
      'spaces/auth/spaces/login/modules/paper/section.tex',
      'spaces/auth/spaces/login/spaces/otp/modules/paper/section.tex',
    ])
    expect(spaceNarrowed([], paper, null)).toBeNull()
    expect(spaceNarrowed(['billing'], paper, null)?.files).toEqual(['spaces/billing/modules/paper/section.tex'])
    expect(spaceNarrowed(['auth'], paper, { pages: 3, map: { 'spaces/auth/modules/paper/section.tex': [{ page: 2, from: 1, to: 1 }] } })?.pages).toEqual([2])
  })
})

describe('starting on the tree', () => {
  test('a depth-2 space’s section in its own folder, and the frame once when Root has none', () => {
    const fresh = onTree('fresh')
    const started = startPaper(PROJECT_PAPER, fresh, undefined, ['auth', 'login'])
    expect(started.ok).toBe(true)
    expect(readFileSync(join(paperOf(fresh, []), 'frame.tex'), 'utf8')).toContain('\\documentclass{article}')
    expect(existsSync(join(paperOf(fresh, ['auth', 'login']), 'section.tex'))).toBe(true)
    expect(readPaper(PROJECT_PAPER, fresh)?.files).toEqual(['modules/paper/frame.tex', 'spaces/auth/spaces/login/modules/paper/section.tex'])
    /* Once: the same space again is refused, and Root's frame is left alone by another space's start. */
    expect(startPaper(PROJECT_PAPER, fresh, undefined, ['auth', 'login']).ok).toBe(false)
    writeFileSync(join(paperOf(fresh, []), 'frame.tex'), '\\documentclass{book}\n\\begin{document}\n\\end{document}\n')
    expect(startPaper(PROJECT_PAPER, fresh, undefined, []).ok).toBe(true)
    expect(readFileSync(join(paperOf(fresh, []), 'frame.tex'), 'utf8')).toContain('{book}')
    /* A space the host has not made is not made here. */
    expect(startPaper(PROJECT_PAPER, fresh, undefined, ['gone']).ok).toBe(false)
    expect(existsSync(folderOf(fresh, ['gone']))).toBe(false)
  })
})

describe('the one descriptor', () => {
  test('is at Root, and names the one paper’s files from .kehikot/, its frame first', () => {
    const descriptor = MANIFEST.services?.[DOCUMENT_PROPOSALS] as { root: string; main: string }
    expect(documentRoot(descriptor, 'any-epic', [])).toBe('.kehikot')
    expect(descriptor.main).toBe('modules/paper/frame.tex')
    expect(existsSync(join(project, documentRoot(descriptor, 'any-epic', []), descriptor.main))).toBe(true)
  })
})

describe('saving the one paper to git', () => {
  journey('UC-PAPER-18',
    ["Given the project has a frame, a section and notes", async () => {
      const repo = onTree('committing')
      const git = (...args: string[]) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' })
      git('init', '-q')
      // configured in the repository, not `-c`: commitPaper runs its own git and
      // refuses a guessed identity, and CI has none of its own
      git('config', 'user.name', 't')
      git('config', 'user.email', 't@example.invalid')
      put(join(paperOf(repo, []), 'frame.tex'), '\\documentclass{article}\n\\begin{document}\n\\end{document}\n')
      put(join(paperOf(repo, ['auth']), 'section.tex'), 'Auth.\n')
      put(join(repo, '.kehikot', 'modules', 'notes', 'notes.json'), '{}\n')
      return { repo, git }
    }],
    ["When I save the paper to Git", async ({ repo, git }) => {
      const made = commitPaper(join(repo, '.kehikot'), 'Paper', '', ['modules/paper', 'spaces/auth/modules/paper'])
      return { made, git }
    }],
    ["Then the commit contains only the frame and section", async ({ made, git }) => {
      expect(made.at).toBe('committed')
      const files = git('show', '--name-only', '--format=', 'HEAD').stdout.trim().split('\n').sort()
      expect(files).toEqual(['.kehikot/modules/paper/frame.tex', '.kehikot/spaces/auth/modules/paper/section.tex'])
    }],
  )
})

describe('front and back parts', () => {
  test('a space’s back part comes after its sub-spaces, at every depth, Root included', () => {
    const p = onTree('backs')
    put(join(paperOf(p, []), 'frame.tex'), '\\documentclass{article}\n\\begin{document}\n\\end{document}\n')
    put(join(paperOf(p, []), 'section.tex'), 'Root front.\n')
    put(join(paperOf(p, []), 'back.tex'), '\\printbibliography\n')
    put(join(paperOf(p, ['auth']), 'section.tex'), 'Auth front.\n')
    put(join(paperOf(p, ['auth']), 'back.tex'), 'Auth back.\n')
    put(join(paperOf(p, ['auth', 'login', 'otp']), 'section.tex'), 'Codes.\n')
    put(join(paperOf(p, ['billing']), 'section.tex'), 'Billing.\n')
    const files = readPaper(PROJECT_PAPER, p)!.files
    expect(files).toEqual([
      'modules/paper/frame.tex',
      'modules/paper/section.tex',
      'spaces/auth/modules/paper/section.tex',
      'spaces/auth/spaces/login/spaces/otp/modules/paper/section.tex',
      'spaces/auth/modules/paper/back.tex',
      'spaces/billing/modules/paper/section.tex',
      'modules/paper/back.tex',
    ])
    const driver = driverText(paperAt(PROJECT_PAPER, p)!.layout)
    expect(driver.indexOf('{spaces/auth/modules/paper/}{back}')).toBeGreaterThan(driver.indexOf('{spaces/auth/spaces/login/spaces/otp/modules/paper/}{section}'))
    expect(driver.indexOf('{modules/paper/}{back}')).toBeGreaterThan(driver.indexOf('{spaces/billing/modules/paper/}{section}'))
    /* A back part belongs to its space: narrowing to Auth keeps Auth's, and not Root's. */
    expect(filesOfSpace(files, ['auth'])).toContain('spaces/auth/modules/paper/back.tex')
    expect(filesOfSpace(files, ['auth'])).not.toContain('modules/paper/back.tex')
  })

  test('the move puts the papers’ bibliography lines in Root’s back part, once', () => {
    const p = onTree('moving-backs')
    const paper = (epic: string, body: string) => put(join(p, '.kehikot', 'paper', epic, 'main.tex'), `\\documentclass{article}\n\\usepackage{biblatex}\n\\begin{document}\n${body}\n\\end{document}\n`)
    paper('auth', 'Auth.\n\\printbibliography')
    paper('billing', 'Billing.\n\\printbibliography')
    expect(moveIntoTree(p, { tree: TREE, holds: [{ epic: 'auth', path: ['auth'] }, { epic: 'billing', path: ['billing'] }] } as never).outcome).toBe('moved')
    expect(readFileSync(join(paperOf(p, []), 'back.tex'), 'utf8')).toBe('\\printbibliography\n')
    expect(readFileSync(join(paperOf(p, ['auth']), 'section.tex'), 'utf8')).not.toContain('printbibliography')
  })
})

describe('the page reloads for the paper’s own writes', () => {
  test('on the tree only under modules/paper/ at any depth; an epic’s folder, any write', () => {
    const layout = paperAt(PROJECT_PAPER, project)!.layout
    expect(writesPaper(layout, 'modules/paper/frame.tex')).toBe(true)
    expect(writesPaper(layout, 'spaces/auth/spaces/login/modules/paper/fig/a.png')).toBe(true)
    expect(writesPaper(layout, 'modules/notes/notes.json')).toBe(false)
    expect(writesPaper(layout, 'spaces/auth/modules/slides/deck.md')).toBe(false)
    expect(writesPaper(layout, 'host/spaces.json')).toBe(false)
    expect(writesPaper({ frame: 'main.tex', frameBase: '', sections: [], folders: [''] }, 'anything.tex')).toBe(true)
  })
})

describe('starting from a folder on the tree', () => {
  test('copies it into the space’s section folder, its main.tex split into the frame and the section', () => {
    const p = onTree('from-folder')
    const template = join(home, 'venue')
    put(join(template, 'main.tex'), '\\documentclass{book}\n\\usepackage{graphicx}\n\\begin{document}\nVenue words.\n\\end{document}\n')
    put(join(template, 'figures', 'logo.txt'), 'logo')
    const started = startPaper(PROJECT_PAPER, p, { folder: template }, ['billing'])
    expect(started.ok).toBe(true)
    expect(readFileSync(join(paperOf(p, []), 'frame.tex'), 'utf8')).toContain('\\usepackage{graphicx}')
    expect(readFileSync(join(paperOf(p, ['billing']), 'section.tex'), 'utf8')).toBe('Venue words.\n')
    expect(readFileSync(join(paperOf(p, ['billing']), 'figures', 'logo.txt'), 'utf8')).toBe('logo')
    expect(existsSync(join(paperOf(p, ['billing']), 'main.tex'))).toBe(false)
  })
})
