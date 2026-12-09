import { inSubtree, spaceOfKehikotPath } from 'kehikot-module-protocol'

/**
 * The one paper of a project on the tree of spaces answers to this name on the wire, wherever in the tree
 * the person is: there is one, and which part of it is on show is the space, not the name. Shared by the
 * server (`store.ts`) and the page.
 */
export const PROJECT_PAPER = 'project'

/**
 * The files of the one paper a space shows: its own section and those of every space under it, with what
 * they name beside them — the files whose folder is in the space's subtree (`spaceOfKehikotPath`,
 * `inSubtree`). Root shows every file. The same rule at every depth.
 */
export function filesOfSpace(files: readonly string[], space: readonly string[]): string[] {
  return files.filter((file) => {
    const found = spaceOfKehikotPath(file)
    return found !== null && inSubtree([...space], found.ids)
  })
}
