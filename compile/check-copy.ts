import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

import { projectOf } from '../store.ts'
import { linked, names, real } from './build.ts'

const MAX_LINKS = 3000

/**
 * The paper's folder in `tree`, as links, with these files as real files of
 * their own; answers where in `tree` it is.
 *
 * Every file written here is NEW (`wx`), in a folder that is really in `tree`:
 * a link to the person's file is never opened for writing, whatever went
 * wrong before.
 */
export function copied(root: string, project: string | null, tree: string, changed: ReadonlyMap<string, Buffer>): string {
  mkdirSync(tree, { recursive: true })
  const top = project ? (real(project) ?? projectOf(project)) : null
  const up = top && root.startsWith(`${top}/`) ? relative(top, root).split('/') : []
  let from = top && up.length ? top : root
  let at = tree
  for (const part of up) {
    for (const name of names(from).slice(0, MAX_LINKS)) if (!name.startsWith('.') && name !== part) symlinkSync(join(from, name), join(at, name))
    from = join(from, part)
    at = join(at, part)
    mkdirSync(at)
  }
  const folders = new Set<string>()
  for (const file of changed.keys()) for (let dir = dirname(file); dir !== '.'; dir = dirname(dir)) folders.add(dir)
  linked(root, at, folders, new Set(changed.keys()))
  const home = realpathSync(tree)
  for (const [file, bytes] of changed) {
    const to = join(at, file)
    const dir = realpathSync(dirname(to))
    if (dir !== home && !dir.startsWith(`${home}/`)) throw new Error(`${file} is not in the copy`)
    writeFileSync(to, bytes, { flag: 'wx' })
  }
  return at
}
