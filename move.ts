import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { flatten, moduleDir, nodeOf, rooted, spaceIdsOf, spaceOfHeld } from 'kehikot-module-protocol'
import { copyIntoTree, movedIntoTree, projectOnTree, type TreeCopy } from 'kehikot-module-protocol/serve'

import { ID } from './manifest.ts'
import { BACK, CLASHES_BEGIN, CLASHES_END, FRAME, MAIN, SECTION, confine, isEpic } from './store.ts'
import { type TreeAt } from './tree.ts'

/**
 * The one-time move of a project's papers into its one paper on the tree of spaces.
 *
 * Before the tree, each epic had its own paper, `.kehikot/paper/<epic>/main.tex` and what it includes: a
 * whole document each, with a preamble of its own. On the tree a project has ONE paper (`store.ts`,
 * `Layout`): Root's frame holds the one preamble, and each space's own text is `section.tex` in its own
 * folder. So the move, once per project, the first time this module sees the project on the tree:
 *
 *  - Each epic's paper goes to the space that holds the epic now (`spaceOfHeld`), and one whose epic is
 *    not in the tree to Root: the same rule for every paper, Root's included. Its `main.tex` is split at
 *    `\begin{document}`: what is inside the document becomes the space's `section.tex`, and every other
 *    file of its folder goes beside it as it was, so what the text names by a relative path is still
 *    where it says.
 *  - Every preamble's lines go up into Root's `frame.tex`, each once: a line two papers both have is one
 *    line. A real clash — the same macro defined differently, the same package with different options,
 *    two titles, two document classes — is not guessed at: neither side goes in, both are listed in the
 *    frame in a block the person settles (`CLASHES_BEGIN`), and that block is what the page raises in
 *    the person's Inbox until it is gone (`clashesIn`).
 *  - A space gets one paper. A second one for the same space (two papers of epics no longer in the tree,
 *    which both land at Root) is not moved and is listed in the same block.
 *
 * Through the protocol's one move (`copyIntoTree`: staged, read back, switched by Root's `moved.json`
 * last). The flat folder is never touched: the person removes it.
 */

/** What a move did, for the caller to say and for tests. */
export interface Moved {
  outcome: 'moved' | 'already' | 'nothing' | 'refused' | 'flat'
  why: string
  /** Each paper moved, and the space it went to (ids, root first; `[]` is Root). */
  papers: { epic: string; space: string[] }[]
  /** What the person is asked to settle: the lines of the block written into the frame. */
  settle: string[]
}

/** The first `\begin{document}` and the last `\end{document}` outside a comment, split there. */
export function splitDocument(source: string): { preamble: string; body: string } {
  let offset = 0
  let begin = -1
  for (const line of source.split('\n')) {
    /* Found in the line's code, counted in the line as written. */
    const at = line.replace(/(^|[^\\])%.*$/, '$1').indexOf('\\begin{document}')
    if (at !== -1) {
      begin = offset + at
      break
    }
    offset += line.length + 1
  }
  if (begin === -1) return { preamble: '', body: source }
  const after = begin + '\\begin{document}'.length
  const end = source.lastIndexOf('\\end{document}')
  return { preamble: source.slice(0, begin), body: source.slice(after, end > after ? end : undefined) }
}

/** A preamble as whole commands: a command whose braces run over several lines is one. Comments and blank lines are left out. */
export function preambleLines(preamble: string): string[] {
  const out: string[] = []
  let held = ''
  let depth = 0
  for (const raw of preamble.split('\n')) {
    const line = raw.replace(/(^|[^\\])%.*$/, '$1').trimEnd()
    if (!held && !line.trim()) continue
    held = held ? `${held}\n${line}` : line.trim()
    for (const char of line.replace(/\\[{}]/g, '')) depth += char === '{' ? 1 : char === '}' ? -1 : 0
    if (depth <= 0) {
      if (held.trim()) out.push(held)
      held = ''
      depth = 0
    }
  }
  if (held.trim()) out.push(held)
  return out
}

/**
 * What a preamble line is about, so two papers' lines can be compared: the class, a package (by its names),
 * a macro, environment or theorem (by its name), the title, author or date; anything else is only itself,
 * and only the same line is the same.
 */
export function preambleKey(line: string): string {
  const flat = line.replace(/\s+/g, ' ').trim()
  if (/^\\documentclass\b/.test(flat)) return 'class'
  const pkg = flat.match(/^\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/)
  if (pkg) return `package:${pkg[1]!.split(',').map((one) => one.trim()).sort().join(',')}`
  const command = flat.match(/^\\(?:newcommand|renewcommand|providecommand|DeclareMathOperator|DeclareRobustCommand)\*?\s*\{?\s*(\\[A-Za-z@]+)/)
  if (command) return `define:${command[1]}`
  const def = flat.match(/^\\(?:def|gdef|edef|xdef|let)\s*(\\[A-Za-z@]+)/)
  if (def) return `define:${def[1]}`
  const env = flat.match(/^\\(?:newenvironment|renewenvironment|newtheorem)\*?\s*\{([^}]+)\}/)
  if (env) return `environment:${env[1]}`
  const setting = flat.match(/^\\(title|author|date)\b/)
  if (setting) return `setting:${setting[1]}`
  return `line:${flat}`
}

/** The class a frame starts with when the papers do not agree on one: a starting point, as a new paper's is, not either side. */
const NEUTRAL_CLASS = '\\documentclass{article}'

/**
 * One frame out of several preambles, in the order given: each line once, every clash left out and listed.
 * `settle` holds the block's lines (each clashing line with the paper it came from), without comment marks.
 */
export function mergedFrame(preambles: readonly { from: string; lines: readonly string[] }[], titled: boolean, more: readonly string[] = []): { frame: string; settle: string[] } {
  const byKey = new Map<string, { texts: Map<string, string[]>; order: number }>()
  let order = 0
  for (const { from, lines } of preambles) {
    for (const line of lines) {
      const key = preambleKey(line)
      const text = line.replace(/[ \t]+/g, ' ').trim()
      const one = byKey.get(key) ?? { texts: new Map<string, string[]>(), order: order++ }
      byKey.set(key, one)
      one.texts.set(text, [...(one.texts.get(text) ?? []), from])
    }
  }
  const kept: string[] = []
  const settle: string[] = []
  let documentclass: string | null = null
  for (const [key, one] of [...byKey].sort((a, b) => a[1].order - b[1].order)) {
    if (one.texts.size === 1) {
      const [text] = one.texts.keys()
      if (key === 'class') documentclass = text!
      else kept.push(text!)
      continue
    }
    for (const [text, froms] of one.texts) for (const line of text.split('\n')) settle.push(`${line}    (from ${froms.join(', ')})`)
  }
  settle.push(...more)
  const block = settle.length ? [CLASHES_BEGIN, ...settle.map((line) => `% ${line}`), CLASHES_END] : []
  /* The title printed once, where the paper starts, when the papers printed one and agree on it: `\\maketitle` with no `\\title` is an error. */
  const title = titled && kept.some((line) => preambleKey(line) === 'setting:title')
  const frame = [documentclass ?? NEUTRAL_CLASS, ...kept, ...block, '', '\\begin{document}', ...(title ? ['', '\\maketitle'] : []), '', '\\end{document}', ''].join('\n')
  return { frame, settle }
}

/** A line that prints the bibliography: it goes in Root's back part, after every space, not inside one space's section. */
const PRINTS_BIBLIOGRAPHY = /^\s*\\(?:printbibliography|bibliographystyle|bibliography)\b/

/**
 * A section's text: the document's body, without the title it printed (the frame's is the paper's), without
 * the lines that print a bibliography (`back`: Root's back part prints it once, after every space), and no
 * blank lines around it.
 */
export function sectionText(body: string): { text: string; titled: boolean; back: string[] } {
  let titled = false
  const back: string[] = []
  const lines = body.split('\n').filter((line) => {
    if (PRINTS_BIBLIOGRAPHY.test(line)) {
      back.push(line.trim())
      return false
    }
    if (line.trim() !== '\\maketitle') return true
    titled = true
    return false
  })
  while (lines.length && !lines[0]!.trim()) lines.shift()
  while (lines.length && !lines.at(-1)!.trim()) lines.pop()
  return { text: `${lines.join('\n')}\n`, titled, back }
}

/** The epics' papers in the flat folder, by name: each a folder holding `main.tex`. */
function flatPapers(dir: string): string[] {
  let names: string[] = []
  try {
    names = readdirSync(dir).sort()
  } catch {
    return []
  }
  return names.filter((name) => {
    if (!isEpic(name)) return false
    try {
      return statSync(join(dir, name, MAIN)).isFile()
    } catch {
      return false
    }
  })
}

/**
 * Move the project's papers into its one paper, once. Idempotent: with Root's `moved.json` there it does
 * nothing. `flat` for a project the host has not moved to the tree. Never throws.
 */
export function moveIntoTree(project: string, at: TreeAt): Moved {
  const none = (outcome: Moved['outcome'], why = ''): Moved => ({ outcome, why, papers: [], settle: [] })
  if (!projectOnTree(project)) return none('flat')
  if (movedIntoTree(project, ID)) return none('already')
  const flat = moduleDir(project, ID) as string

  /* Where each paper goes, in the tree's order, Root first: each to the space holding its epic now. */
  const order = flatten(rooted(at.tree)).map(({ node }) => node.ids.join('/'))
  const placed = flatPapers(flat).map((epic) => {
    const held = spaceOfHeld(at.holds, epic)
    return { epic, space: held && nodeOf(at.tree, held) ? held : [] }
  })
  placed.sort((a, b) => order.indexOf(a.space.join('/')) - order.indexOf(b.space.join('/')) || a.epic.localeCompare(b.epic))

  const claimed = new Map<string, string>()
  const papers: Moved['papers'] = []
  const more: string[] = []
  const preambles: { from: string; lines: string[] }[] = []
  const entries: TreeCopy[] = []
  let titled = false
  /* Root's back part: each paper's bibliography lines, once, and the first paper that had them. */
  const back: string[] = []
  let backFrom = ''
  for (const one of placed) {
    const key = one.space.join('/')
    const where = key ? one.space.join('/') : 'Root'
    const names = (() => {
      try {
        return readdirSync(join(flat, one.epic)).sort()
      } catch {
        return null
      }
    })()
    const taken = claimed.get(key)
    if (taken !== undefined || !names || names.includes(SECTION) || names.includes(FRAME)) {
      const why = taken !== undefined ? `${where} already has the paper of ${taken}` : `its folder already has a ${names?.includes(FRAME) ? FRAME : SECTION}, or could not be read`
      more.push(`Not moved: the paper of ${one.epic} (.kehikot/paper/${one.epic}/), because ${why}. Its text is still in that folder.`)
      continue
    }
    const path = confine(flat, join(one.epic, MAIN))
    let source = ''
    try {
      source = path ? readFileSync(path, 'utf8') : ''
    } catch {
      source = ''
    }
    claimed.set(key, one.epic)
    papers.push({ epic: one.epic, space: spaceIdsOf(one.space) })
    const { preamble, body } = splitDocument(source)
    preambles.push({ from: one.epic, lines: preambleLines(preamble) })
    const section = sectionText(body)
    titled ||= section.titled
    for (const line of section.back) if (!back.includes(line)) back.push(line)
    if (section.back.length && !backFrom) backFrom = `${one.epic}/${MAIN}`
    entries.push({ from: `${one.epic}/${MAIN}`, text: section.text, to: { space: one.space, path: SECTION } })
    /* Everything else of the folder beside it, as it was. A dot-entry is a repository's or an editor's, not the paper's. */
    for (const name of names) if (name !== MAIN && !name.startsWith('.')) entries.push({ from: `${one.epic}/${name}`, to: { space: one.space, path: name } })
  }
  if (!papers.length) {
    const done = copyIntoTree(project, ID, [])
    return done.outcome === 'refused' ? none('refused', done.why) : none('nothing')
  }

  const { frame, settle } = mergedFrame(preambles, titled, more)
  /* `from` names a file the frame was made of, for `moved.json`: the first paper's `main.tex`. */
  entries.unshift({ from: `${papers[0]!.epic}/${MAIN}`, text: frame, to: { space: [], path: FRAME } })
  if (back.length && !entries.some((entry) => spaceIdsOf(entry.to.space).length === 0 && entry.to.path === BACK)) {
    entries.push({ from: backFrom, text: `${back.join('\n')}\n`, to: { space: [], path: BACK } })
  }
  const done = copyIntoTree(project, ID, entries)
  if (done.outcome === 'refused') return { ...none('refused', done.why) }
  return { outcome: done.outcome === 'moved' ? 'moved' : done.outcome, why: '', papers, settle }
}
