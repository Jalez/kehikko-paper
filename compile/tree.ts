import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { Layout } from '../store.ts'

/**
 * Where the engine runs for a paper whose sections are kept in folders of their own: the project's one paper
 * on the tree of spaces (`Layout` in `store.ts`).
 *
 * LaTeX reads its files from the folder it runs in, and the sections of the one paper are in the tree's
 * folders, beside every other module's files. So the build runs in a folder of LINKS, made again when what it
 * is made of changes, under the paper's build folder: each paper folder of the tree linked in at the same name it has in
 * `.kehikot/` (`modules/paper`, `spaces/auth/modules/paper`, …), and nothing else of `.kehikot/`, and beside
 * them the one file this module writes, the driver, `main.tex`. The driver includes Root's frame and, at the
 * end of its document, each section in the tree's order under its space's heading, with the `import`
 * package's `\import{<folder>/}{section}`, so every name a section gives — an `\input`, a figure — resolves
 * against that section's own folder, at any depth. SyncTeX names the files by their names in this folder,
 * which are the paper's own names.
 *
 * Narrowed to a space, the driver includes only that space's subtree (`only`): the same driver, fewer
 * sections.
 */

/** The parser's heading level (`\section` is 2) as the command that prints it; past `\subparagraph`, none. */
const COMMANDS: Record<number, string> = { 2: 'section', 3: 'subsection', 4: 'subsubsection', 5: 'paragraph', 6: 'subparagraph' }

/** A space's name as text TeX prints as written. */
export function texText(text: string): string {
  return text.replace(/[\\{}$&#^_%~]/g, (char) =>
    char === '\\' ? '\\textbackslash{}' : char === '~' ? '\\textasciitilde{}' : char === '^' ? '\\textasciicircum{}' : `\\${char}`,
  )
}

/** The heading a space's section is printed under: its name at its level, or past the last level a styled paragraph of its own. */
export function headingTex(heading: { level: number; text: string }): string {
  const command = COMMANDS[heading.level]
  const text = texText(heading.text)
  return command ? `\\${command}{${text}}` : `\\par\\medskip\\noindent\\textbf{${text}}\\par\\nobreak`
}

/** The driver: Root's frame, and each section given (all of them, or `only` those) at the end of its document, in order. */
export function driverText(layout: Layout, only: readonly string[] | null = null): string {
  const sections = layout.sections.filter((one) => !only || only.includes(one.file))
  return [
    '% Made by Kehikot Paper for this build: Root\'s frame, then each space\'s section in the tree\'s order.',
    '% Not a file of the project; it is made again for every compile.',
    '\\RequirePackage{import}',
    '\\AtEndDocument{%',
    ...sections.map((one) => `${one.heading ? headingTex(one.heading) : ''}\\import{${one.base}/}{${one.file.slice(one.base.length + 1).replace(/\.tex$/, '')}}%`),
    '}',
    `\\import{${layout.frameBase}/}{${layout.frame.slice(layout.frameBase.length + 1).replace(/\.tex$/, '')}}`,
    '',
  ].join('\n')
}

/** Whether a paper is kept in folders of its own, and so is built from a folder of links (`linkedTree`): the one paper on the tree. */
export function inFolders(layout: Layout): boolean {
  return layout.frameBase !== ''
}

/** Beside the links: what they were made of, so an unchanged tree is not made again. A dot-file, which `inputsOf` passes over. */
const MADE_OF = '.made-of'

/**
 * The folder of links a paper kept in folders is built in: `<dir>/tree`, every paper folder linked in at its
 * own name and the driver written beside them. Answers the folder.
 *
 * Made again only when what it is made of changed — the paper's folder, its folders, the driver. It is asked
 * for on every compile and every read of the suggestions, and making it again each time was a burst of new
 * links and a new driver in the cache folder for nothing.
 */
export function linkedTree(root: string, layout: Layout, dir: string, only: readonly string[] | null = null): string {
  const tree = join(dir, 'tree')
  const driver = driverText(layout, only)
  const madeOf = JSON.stringify([root, layout.folders, driver])
  try {
    if (readFileSync(join(tree, MADE_OF), 'utf8') === madeOf) return tree
  } catch {
    /* Never made, or made by an older build: made now. */
  }
  rmSync(tree, { recursive: true, force: true })
  mkdirSync(tree, { recursive: true })
  for (const folder of layout.folders) {
    mkdirSync(dirname(join(tree, folder)), { recursive: true })
    symlinkSync(join(root, folder), join(tree, folder))
  }
  writeFileSync(join(tree, 'main.tex'), driver)
  /* Last, so a tree cut off half-way is made again. */
  writeFileSync(join(tree, MADE_OF), madeOf)
  return tree
}
