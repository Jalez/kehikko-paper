import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'

import type { SpaceNode } from 'kehikot-module-protocol'

import { buildDir, compile, compilePart, forgetBuilds, readPdf, syncForward } from '../compile/build.ts'
import { driverText, headingTex } from '../compile/tree.ts'
import { PROJECT_PAPER, paperAt } from '../store.ts'
import { knowTree } from '../tree.ts'

/**
 * The one paper on the tree, compiled: from a folder of links to the paper's folders, with a driver that
 * includes Root's frame and each section from its own folder (`compile/tree.ts`). With an engine that is not
 * one, for what it is given and where; and, where this machine has Tectonic, for real: a figure named by a
 * relative path in a depth-2 section compiles, and SyncTeX finds that section's lines in the PDF.
 */

const home = realpathSync(mkdtempSync(join(tmpdir(), 'paper-tree-build-')))
const project = join(home, 'project')
const kehikot = join(project, '.kehikot')
let pathWas: string | undefined

const TREE: SpaceNode[] = [
  { id: 'auth', name: 'Auth & sign-in', children: [{ id: 'login', name: 'Login', children: [{ id: 'otp', name: 'Codes', children: [] }] }] },
]
const paperFolder = (ids: string[]) => join(kehikot, ...ids.flatMap((id) => ['spaces', id]), 'modules', 'paper')
function put(path: string, text: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
/* A one-pixel PNG. */
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082', 'hex')

const FAKE = `#!/bin/sh
while [ $# -gt 1 ]; do
  if [ "$1" = "--outdir" ]; then OUT="$2"; fi
  shift
done
/bin/pwd > "$OUT/cwd"
/bin/cat "$1" > "$OUT/driver"
/bin/cat "$1" > "$OUT/main.pdf"
exit 0
`

beforeAll(() => {
  put(join(kehikot, 'modules', 'host', 'space.json'), '{}')
  put(join(paperFolder([]), 'frame.tex'), '\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\n\\end{document}\n')
  put(join(paperFolder([]), 'section.tex'), 'Root text.\n')
  put(join(paperFolder(['auth']), 'section.tex'), 'Auth text.\n\\input{chapters/one}\n')
  put(join(paperFolder(['auth']), 'chapters', 'one.tex'), 'Chapter one of auth.\n')
  put(join(paperFolder(['auth', 'login']), 'section.tex'), 'Login text, with a figure.\n\n\\includegraphics[width=1cm]{figs/dot.png}\n')
  put(join(paperFolder(['auth', 'login']), 'figs', 'dot.png'), PNG)
  put(join(paperFolder(['auth', 'login', 'otp']), 'section.tex'), 'Codes text.\n')
  knowTree(project, { tree: TREE, holds: [] })
})

afterAll(() => {
  forgetBuilds()
  if (pathWas !== undefined) process.env.PATH = pathWas
  rmSync(buildDir(kehikot), { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

describe('the driver', () => {
  test('includes the frame and every section from its own folder, under its space’s name at its depth', () => {
    const layout = paperAt(PROJECT_PAPER, project)!.layout
    const text = driverText(layout)
    expect(text).toContain('\\RequirePackage{import}')
    expect(text).toContain('\\import{modules/paper/}{section}%')
    expect(text).toContain('\\section{Auth \\& sign-in}\\import{spaces/auth/modules/paper/}{section}%')
    expect(text).toContain('\\subsection{Login}\\import{spaces/auth/spaces/login/modules/paper/}{section}%')
    expect(text).toContain('\\subsubsection{Codes}\\import{spaces/auth/spaces/login/spaces/otp/modules/paper/}{section}%')
    expect(text.trimEnd().endsWith('\\import{modules/paper/}{frame}')).toBe(true)
    expect(text.indexOf('{auth/')).toBe(-1)
    /* Narrowed to a space: the same driver with that subtree's sections only. */
    const login = driverText(layout, ['spaces/auth/spaces/login/modules/paper/section.tex', 'spaces/auth/spaces/login/spaces/otp/modules/paper/section.tex'])
    expect(login).not.toContain('{Auth')
    expect(login).toContain('\\subsection{Login}')
    expect(login).toContain('\\subsubsection{Codes}')
  })

  test('one level deeper per depth, and past the last level a paragraph of its own', () => {
    expect(headingTex({ level: 6, text: 'Five down' })).toBe('\\subparagraph{Five down}')
    expect(headingTex({ level: 7, text: 'Six_down' })).toBe('\\par\\medskip\\noindent\\textbf{Six\\_down}\\par\\nobreak')
  })
})

describe('a compile with an engine that is not one', () => {
  beforeAll(() => {
    const bin = join(home, 'bin')
    put(join(bin, 'tectonic'), FAKE)
    chmodSync(join(bin, 'tectonic'), 0o755)
    pathWas = process.env.PATH
    process.env.PATH = `${bin}:${pathWas ?? ''}`
  })
  afterAll(() => {
    process.env.PATH = pathWas
  })

  test('runs in a folder of links to the paper’s folders, gives it the driver, and writes nothing into the project', async () => {
    const before = readdirSync(paperFolder([])).sort()
    const status = (await compile(PROJECT_PAPER, project))!
    expect(status.last?.ok).toBe(true)
    const tree = join(buildDir(kehikot), 'tree')
    expect(realpathSync(readFileSync(join(buildDir(kehikot), 'work', 'cwd'), 'utf8').trim())).toBe(realpathSync(tree))
    expect(readFileSync(join(buildDir(kehikot), 'work', 'driver'), 'utf8')).toBe(driverText(paperAt(PROJECT_PAPER, project)!.layout))
    expect(realpathSync(join(tree, 'spaces', 'auth', 'spaces', 'login', 'modules', 'paper', 'figs', 'dot.png'))).toBe(join(paperFolder(['auth', 'login']), 'figs', 'dot.png'))
    /* Only the paper's folders: no other module's, no host's. */
    expect(existsSync(join(tree, 'modules', 'host'))).toBe(false)
    expect(readdirSync(paperFolder([])).sort()).toEqual(before)
    expect(existsSync(join(kehikot, 'main.tex'))).toBe(false)
  })

  test('narrowed to a space, compiles a driver with only its subtree, as a part of its own', async () => {
    const files = ['spaces/auth/spaces/login/modules/paper/section.tex', 'spaces/auth/spaces/login/spaces/otp/modules/paper/section.tex']
    const made = (await compilePart(PROJECT_PAPER, project, files))!
    expect(made.part?.cannot).toBeNull()
    expect(made.part?.only).toEqual(files)
    expect(made.part?.last?.ok).toBe(true)
    const pdf = Buffer.from(readPdf(PROJECT_PAPER, project, made.part!.key)!.bytes).toString()
    expect(pdf).toContain('\\subsection{Login}')
    expect(pdf).not.toContain('{Auth')
  })
})

const tectonic = (() => {
  const found = spawnSync('/bin/sh', ['-c', 'command -v tectonic'], { encoding: 'utf8' })
  return found.status === 0 ? found.stdout.trim() : null
})()

describe('a compile with Tectonic, where this machine has it', () => {
  test.skipIf(!tectonic)('a relative-path figure in a depth-2 section compiles, and SyncTeX finds that section', async () => {
    forgetBuilds()
    const status = (await compile(PROJECT_PAPER, project))!
    expect(status.last?.problems.filter((one) => one.severity === 'error')).toEqual([])
    expect(status.last?.ok).toBe(true)
    expect(readPdf(PROJECT_PAPER, project)!.bytes.length).toBeGreaterThan(1000)
    const login = 'spaces/auth/spaces/login/modules/paper/section.tex'
    expect(Object.keys(status.pdf!.map)).toContain(login)
    const found = syncForward(PROJECT_PAPER, project, login, 1, 1)
    expect(found?.rects.length).toBeGreaterThan(0)
  }, 180_000)
})
