import { type SpaceHold, type SpaceNode } from 'kehikot-module-protocol'
import { askHost, projectOnTree } from 'kehikot-module-protocol/serve'

import { ID } from './manifest.ts'

/**
 * The project's tree of spaces, as the host last said it (`spaces.tree`).
 *
 * Once the host has moved a project's `.kehikot` to the tree (`projectOnTree`), the project has ONE paper:
 * Root's frame and each space's own section, kept in that space's folder and read in the tree's order
 * (`store.ts`). Which spaces there are, their names and their order are the host's to say — a module reads
 * the tree from `spaces.tree`, never from the folders, where a deleted mark or a torn order is not visible.
 *
 * The store is synchronous and is read from many places (the page's requests, the build queue, the
 * checks of suggestions), so the tree is asked of the host where a request comes in (`learnTree`, from
 * `answer` in `doors.ts`) and kept here per project; the readers take the last one said. A project the
 * host has said nothing about yet has no tree here, and on the tree nothing is read or written until it has.
 */
export interface TreeAt {
  tree: readonly SpaceNode[]
  /** Where each epic and part is held now: where an epic's paper goes in the one-time move (`spaceOfHeld`). */
  holds: readonly SpaceHold[]
}

const known = new Map<string, TreeAt>()

/** The tree the host last said for a project (a resolved path, as `projectOf` makes it), or null. */
export function treeOf(project: string): TreeAt | null {
  return known.get(project) ?? null
}

/** Keep what the host said about a project's tree; null forgets it. For `learnTree`, and for tests. */
export function knowTree(project: string, at: TreeAt | null): void {
  if (at) known.set(project, { tree: at.tree, holds: at.holds })
  else known.delete(project)
}

/** What asks the host. */
async function fromHost(project: string): Promise<TreeAt | null> {
  const asked = await askHost('spaces.tree', {}, { module: ID, project })
  return asked.ok ? { tree: asked.data.tree, holds: asked.data.holds ?? [] } : null
}

let ask = fromHost

/** For tests, which have no host: how the tree is asked for, until null puts the host back. */
export function askTreeWith(these: ((project: string) => Promise<TreeAt | null>) | null): void {
  ask = these ?? fromHost
}

/**
 * Ask the host for a project's tree, when the project is on the tree, and keep it. A host that does not
 * answer leaves the last tree it said standing: the folders did not move because a question failed.
 * Never throws.
 */
export async function learnTree(project: string): Promise<TreeAt | null> {
  if (!projectOnTree(project)) return null
  try {
    const at = await ask(project)
    if (at) knowTree(project, at)
  } catch {
    /* No host to ask: what it said last stands. */
  }
  return treeOf(project)
}
