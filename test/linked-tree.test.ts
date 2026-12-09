import { afterAll, describe, expect, test } from 'bun:test'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { linkedTree } from '../compile/tree.ts'
import type { Layout } from '../store.ts'

/** The folder of links is asked for on every compile and every read of suggestions; it is made again only when it would differ. */

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'paper-linked-tree-')))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const root = join(scratch, '.kehikot')
const build = join(scratch, 'build')
mkdirSync(join(root, 'modules', 'paper'), { recursive: true })
mkdirSync(join(root, 'spaces', 'auth', 'modules', 'paper'), { recursive: true })

const layout: Layout = {
  frame: 'modules/paper/frame.tex',
  frameBase: 'modules/paper',
  sections: [{ file: 'spaces/auth/modules/paper/section.tex', base: 'spaces/auth/modules/paper', heading: { level: 2, text: 'Auth' } }],
  folders: ['modules/paper', 'spaces/auth/modules/paper'],
}

describe('the folder of links', () => {
  test('asked for again with nothing changed, writes nothing', () => {
    const tree = linkedTree(root, layout, build)
    const old = new Date('2020-01-01T00:00:00Z')
    utimesSync(join(tree, 'main.tex'), old, old)
    const link = lstatSync(join(tree, 'modules', 'paper')).ino
    expect(linkedTree(root, layout, build)).toBe(tree)
    expect(lstatSync(join(tree, 'main.tex')).mtimeMs).toBe(old.getTime())
    expect(lstatSync(join(tree, 'modules', 'paper')).ino).toBe(link)
  })

  test('made again when what it is made of changed', () => {
    const tree = linkedTree(root, layout, build)
    const fewer: Layout = { ...layout, sections: [] }
    linkedTree(root, fewer, build)
    expect(readFileSync(join(tree, 'main.tex'), 'utf8')).not.toContain('Auth')
  })
})
