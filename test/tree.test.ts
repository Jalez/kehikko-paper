import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import type { SpaceNode } from 'kehikot-module-protocol'

import { moveIntoTree, preambleKey, splitDocument } from '../move.ts'
import { PROJECT_PAPER, clashesIn, keepsPapers, listPapers, paperKey, readFigure, readPaper, readSource, writeFile } from '../store.ts'
import { knowTree, type TreeAt } from '../tree.ts'

/**
 * One paper per project, on the tree of spaces.
 *
 * Root's folder holds the frame (`frame.tex`, the one preamble); every space, Root among them, keeps its own
 * text in its own folder (`section.tex`), and the paper reads them in the tree's order, each under its
 * space's name at the level its depth gives. Tested at Root, at depth 1 and at depth 3, with a section's
 * own relative names (an `\input`, a figure) resolving against that section's folder — and the one-time
 * move of a project's epic papers into it, with a clash between two preambles.
 */

const home = realpathSync(mkdtempSync(join(tmpdir(), 'paper-tree-')))
afterAll(() => rmSync(home, { recursive: true, force: true }))

/** A file under a folder, its folders made. */
function put(path: string, text: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

/** A folder of a space, as the host makes it: `.kehikot/spaces/<a>/spaces/<b>…`, Root's being `.kehikot` itself. */
const spaceFolder = (project: string, ids: string[]) => join(project, '.kehikot', ...ids.flatMap((id) => ['spaces', id]))
const paperFolder = (project: string, ids: string[]) => join(spaceFolder(project, ids), 'modules', 'paper')

const TREE: SpaceNode[] = [
  {
    id: 'auth',
    name: 'Auth & sign-in',
    children: [{ id: 'login', name: 'Login', children: [{ id: 'otp', name: 'One-time codes', children: [] }] }],
  },
  { id: 'billing', name: 'Billing', children: [] },
]

/** A project the host has moved to the tree: Root's switch and a folder for every space of `tree`. */
function onTree(name: string, tree: readonly SpaceNode[] = TREE, holds: TreeAt['holds'] = []): string {
  const project = join(home, name)
  put(join(project, '.kehikot', 'modules', 'host', 'space.json'), '{}')
  const make = (nodes: readonly SpaceNode[], above: string[]) => {
    for (const node of nodes) {
      mkdirSync(spaceFolder(project, [...above, node.id]), { recursive: true })
      make(node.children, [...above, node.id])
    }
  }
  make(tree, [])
  knowTree(project, { tree, holds })
  return project
}

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082', 'hex')

describe('the one paper of a project on the tree', () => {
  const project = onTree('reading')
  put(join(paperFolder(project, []), 'frame.tex'), '\\documentclass{article}\n\\usepackage{graphicx}\n\\title{The project}\n\\begin{document}\n\\maketitle\n\\end{document}\n')
  put(join(paperFolder(project, []), 'section.tex'), 'Root says this first.\n')
  put(join(paperFolder(project, ['auth']), 'section.tex'), 'Auth opens.\n\n\\input{chapters/one}\n')
  put(join(paperFolder(project, ['auth']), 'chapters', 'one.tex'), 'A chapter of auth, beside its section.\n')
  put(join(paperFolder(project, ['auth', 'login']), 'section.tex'), 'Login shows a figure.\n\n\\begin{figure}\n\\includegraphics{figs/dot.png}\n\\caption{A dot}\n\\end{figure}\n')
  put(join(paperFolder(project, ['auth', 'login']), 'figs', 'dot.png'), PNG)
  put(join(paperFolder(project, ['auth', 'login', 'otp']), 'section.tex'), 'Codes, three spaces down.\n\n\\input{../../../../../../modules/notes/secret}\n')
  put(join(project, '.kehikot', 'modules', 'notes', 'secret.tex'), 'Not the paper.\n')

  test('without a Root section the frame comes first and a child main stays qualified', () => {
    const moved = onTree('no-root-section')
    put(join(paperFolder(moved, []), 'frame.tex'), '\\documentclass{article}\\begin{document}\\end{document}')
    put(join(paperFolder(moved, ['auth']), 'section.tex'), '\\input{main}')
    put(join(paperFolder(moved, ['auth']), 'main.tex'), 'Child')
    const child = 'spaces/auth/modules/paper/main.tex'
    expect(readPaper(PROJECT_PAPER, moved)?.files).toEqual(['modules/paper/frame.tex', 'spaces/auth/modules/paper/section.tex', child])
    expect(readSource(PROJECT_PAPER, child, moved)).toBe('Child')
    expect(readSource(PROJECT_PAPER, 'main.tex', moved)).toBeNull()
  })

  test('answers to one name wherever the person is, and is listed once', () => {
    expect(paperKey('auth', project)).toBe(PROJECT_PAPER)
    expect(paperKey(null, project)).toBe(PROJECT_PAPER)
    expect(keepsPapers(project)).toBe(true)
    expect(listPapers(project).map((one) => one.epic)).toEqual([PROJECT_PAPER])
    expect(readPaper('auth', project)?.files).toEqual(readPaper(PROJECT_PAPER, project)?.files)
  })

  test('reads the frame, then Root, depth 1 and depth 3 in the tree’s order, each under its space’s name', () => {
    const paper = readPaper(PROJECT_PAPER, project)!
    expect(paper.dir).toBe(join(project, '.kehikot'))
    expect(paper.title).toBe('The project')
    expect(paper.files).toEqual([
      'modules/paper/frame.tex',
      'modules/paper/section.tex',
      'spaces/auth/modules/paper/section.tex',
      'spaces/auth/modules/paper/chapters/one.tex',
      'spaces/auth/spaces/login/modules/paper/section.tex',
      'spaces/auth/spaces/login/spaces/otp/modules/paper/section.tex',
    ])
    /* Root's own text has no heading of its own: it is the document's. A space's is its name, one level deeper per depth. */
    expect(paper.outline.map((one) => [one.level, one.text])).toEqual([
      [2, 'Auth & sign-in'],
      [3, 'Login'],
      [4, 'One-time codes'],
    ])
    const texts = paper.blocks.filter((one) => one.kind === 'paragraph').map((one) => one.file)
    expect(texts.indexOf('modules/paper/section.tex')).toBeLessThan(texts.indexOf('spaces/auth/modules/paper/section.tex'))
  })

  test('a section’s own names resolve against its own folder: a chapter at depth 1, a figure at depth 2', () => {
    const paper = readPaper(PROJECT_PAPER, project)!
    expect(paper.pulls['spaces/auth/modules/paper/chapters/one.tex']?.by).toBe('spaces/auth/modules/paper/section.tex')
    const figure = 'spaces/auth/spaces/login/modules/paper/figs/dot.png'
    expect(paper.figures).toEqual([figure])
    expect(readFigure(PROJECT_PAPER, figure, project)?.type).toBe('image/png')
    expect(readSource(PROJECT_PAPER, 'spaces/auth/modules/paper/chapters/one.tex', project)).toContain('beside its section')
  })

  test('nothing outside the paper’s folders is the paper: another module’s file is neither read nor written', () => {
    const paper = readPaper(PROJECT_PAPER, project)!
    expect(paper.files.some((file) => file.includes('notes'))).toBe(false)
    expect(readSource(PROJECT_PAPER, 'modules/notes/secret.tex', project)).toBeNull()
    const written = writeFile(PROJECT_PAPER, { file: 'modules/notes/secret.tex', text: 'x', was: '' }, project)
    expect(written.ok).toBe(false)
    expect(readFileSync(join(project, '.kehikot', 'modules', 'notes', 'secret.tex'), 'utf8')).toBe('Not the paper.\n')
  })

  test('a space with no section of its own is a heading for nothing: it is left out, its children are not', () => {
    const paper = readPaper(PROJECT_PAPER, project)!
    expect(paper.outline.some((one) => one.text === 'Billing')).toBe(false)
  })

  test('with no word from the host about the tree, there is no paper to read rather than a guess at one', () => {
    const blind = onTree('blind')
    put(join(paperFolder(blind, []), 'frame.tex'), '\\documentclass{article}\n\\begin{document}\n\\end{document}\n')
    knowTree(blind, null)
    expect(readPaper(PROJECT_PAPER, blind)).toBeNull()
  })
})

describe('the one-time move into one paper', () => {
  const tex = (preamble: string, body: string) => `${preamble}\n\\begin{document}\n\\maketitle\n${body}\n\\end{document}\n`

  test('splits a document at its first \\begin{document}, a commented one not counted', () => {
    expect(splitDocument('% \\begin{document}\n\\documentclass{a}\n\\begin{document}\nHi\n\\end{document}\n')).toEqual({
      preamble: '% \\begin{document}\n\\documentclass{a}\n',
      body: '\nHi\n',
    })
    expect(preambleKey('\\usepackage[margin=1in]{geometry}')).toBe(preambleKey('\\usepackage{geometry}'))
    expect(preambleKey('\\newcommand{\\x}{A}')).toBe(preambleKey('\\renewcommand\\x{B}'))
  })

  test('each epic’s paper to the space that holds it, its preamble into Root’s frame once, clashes listed and kept out, the flat folder kept', () => {
    /* Billing was moved under Auth: `holds` says so, and its paper follows it. */
    const tree: SpaceNode[] = [{ id: 'auth', name: 'Auth', children: [{ id: 'billing', name: 'Billing', children: [{ id: 'deep', name: 'Deep', children: [] }] }] }]
    const project = onTree('moving', tree, [{ epic: 'billing', path: ['auth', 'billing'] }])
    const flat = join(project, '.kehikot', 'paper')
    put(join(flat, 'auth', 'main.tex'), tex('\\documentclass{article}\n\\usepackage{graphicx}\n\\usepackage[margin=1in]{geometry}\n\\newcommand{\\x}{A}\n\\title{One}', 'Auth text.\n\\input{chapters/a}'))
    put(join(flat, 'auth', 'chapters', 'a.tex'), 'Chapter a.\n')
    put(join(flat, 'billing', 'main.tex'), tex('\\documentclass{article}\n\\usepackage{graphicx}\n\\usepackage{geometry}\n\\newcommand{\\x}{B}\n\\newcommand{\\y}{Y}\n\\title{One}', 'Billing text.'))
    put(join(flat, 'thesis', 'main.tex'), tex('\\documentclass{article}\n\\usepackage{graphicx}', 'Thesis text.'))
    put(join(flat, 'zz-old', 'main.tex'), tex('\\documentclass{article}', 'Another paper with no space.'))
    const before = readFileSync(join(flat, 'auth', 'main.tex'), 'utf8')

    const moved = moveIntoTree(project, { tree, holds: [{ epic: 'billing', path: ['auth', 'billing'] }] })
    expect(moved.outcome).toBe('moved')
    expect(moved.papers).toEqual([
      { epic: 'thesis', space: [] },
      { epic: 'auth', space: ['auth'] },
      { epic: 'billing', space: ['auth', 'billing'] },
    ])

    const frame = readFileSync(join(paperFolder(project, []), 'frame.tex'), 'utf8')
    expect(frame.match(/\\usepackage\{graphicx\}/g)?.length).toBe(1)
    expect(frame).toContain('\\newcommand{\\y}{Y}')
    expect(frame).toContain('\\title{One}')
    expect(frame).toContain('\\maketitle')
    const settle = clashesIn(frame)
    expect(settle).toEqual([
      '\\usepackage[margin=1in]{geometry}    (from auth)',
      '\\usepackage{geometry}    (from billing)',
      '\\newcommand{\\x}{A}    (from auth)',
      '\\newcommand{\\x}{B}    (from billing)',
      'Not moved: the paper of zz-old (.kehikot/paper/zz-old/), because Root already has the paper of thesis. Its text is still in that folder.',
    ])
    /* Neither side of a clash is in the frame outside the block. */
    expect(frame.split('\n').filter((line) => !line.startsWith('%')).some((line) => line.includes('geometry') || line.includes('\\x}'))).toBe(false)

    expect(readFileSync(join(paperFolder(project, ['auth']), 'section.tex'), 'utf8')).toBe('Auth text.\n\\input{chapters/a}\n')
    expect(readFileSync(join(paperFolder(project, ['auth']), 'chapters', 'a.tex'), 'utf8')).toBe('Chapter a.\n')
    expect(readFileSync(join(paperFolder(project, ['auth', 'billing']), 'section.tex'), 'utf8')).toBe('Billing text.\n')
    expect(readFileSync(join(paperFolder(project, []), 'section.tex'), 'utf8')).toBe('Thesis text.\n')
    expect(existsSync(join(paperFolder(project, []), 'moved.json'))).toBe(true)
    expect(readFileSync(join(flat, 'auth', 'main.tex'), 'utf8')).toBe(before)

    /* The one paper reads what was moved, and says what is left to settle. */
    const paper = readPaper(PROJECT_PAPER, project)!
    expect(paper.files).toContain('spaces/auth/modules/paper/chapters/a.tex')
    expect(paper.clashes).toEqual(settle)

    /* Once: a second time moves nothing and keeps what the person may since have changed. */
    writeFileSync(join(paperFolder(project, []), 'section.tex'), 'Edited.\n')
    expect(moveIntoTree(project, { tree, holds: [] }).outcome).toBe('already')
    expect(readFileSync(join(paperFolder(project, []), 'section.tex'), 'utf8')).toBe('Edited.\n')
  })

  test('papers that agree leave nothing to settle', () => {
    const project = onTree('agreeing')
    const flat = join(project, '.kehikot', 'paper')
    put(join(flat, 'auth', 'main.tex'), tex('\\documentclass{article}\n\\usepackage{amsmath}', 'A.'))
    put(join(flat, 'billing', 'main.tex'), tex('\\documentclass{article}\n\\usepackage{amsmath}', 'B.'))
    expect(moveIntoTree(project, { tree: TREE, holds: [] }).settle).toEqual([])
    expect(readPaper(PROJECT_PAPER, project)?.clashes).toEqual([])
  })

  test('a project with no papers is switched all the same, and has none', () => {
    const project = onTree('empty')
    expect(moveIntoTree(project, { tree: TREE, holds: [] }).outcome).toBe('nothing')
    expect(existsSync(join(paperFolder(project, []), 'moved.json'))).toBe(true)
    expect(keepsPapers(project)).toBe(false)
  })
})
