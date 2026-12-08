import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, posix, resolve, sep } from 'node:path'

import { KEHIKOT_DIR, flatten, kehikotDir, moduleDir, moduleFolder, rollUp, rooted, spaceOfKehikotPath, type SubtreeNode } from 'kehikot-module-protocol'
import { ensureModuleDir, projectOnTree } from 'kehikot-module-protocol/serve'

import { NO_BIBLIOGRAPHY, bibFilesNamed, parseBib, resolveCite, type Bibliography } from './latex/bib.ts'
import { onBoundary } from './latex/edit.ts'
import { buildLabelIndex, mapSegments, resolveRef } from './latex/labels.ts'
import { findMacros, parseLatex, plainText, type Block, type Macro, type ParsedDocument } from './latex/parse.ts'
import { ID } from './manifest.ts'
import { filesOf, packageSaid } from './src/lib/files.ts'
import { PROJECT_PAPER, filesOfSpace } from './src/lib/tree-paper.ts'
import { templateById, titleFor, type TemplateFile } from './templates.ts'
import { treeOf } from './tree.ts'

/**
 * The papers on this machine, and the one rule about where they may come from.
 *
 * ## This app owns no data, and that is a deliberate difference from a module that holds its data
 *
 * A module that HOLDS its data keeps it in its own directory, writes it,
 * and the extraction is only real because that stayed true. This module is the
 * other shape. A paper is a `.tex` file somebody is writing in an editor, in a
 * repository with its own history, and the worst thing this app could do is
 * become a second place where one lives. So there is no store here, no seed, no
 * copy and no cache — `readPaper` opens the file every time it is asked.
 *
 * That is not laziness about performance. A paper is being edited WHILE this is
 * running; the whole value of the page is that a reload shows the sentence the
 * author just wrote. A cache here would show the sentence they wrote before
 * lunch, with every symptom of a working app, which is the failure this
 * codebase has spent the most time on.
 *
 * ## The papers are in the project, and the project is named by the host
 *
 * This used to be two environment variables. `KEHIKKO_PAPERS_DIR` named a
 * directory of directories, one per epic; `KEHIKKO_THESIS_DIR` named a second
 * root holding a single document, because a thesis has no parent full of
 * sibling papers to point at. Both are gone, and what replaced them is the
 * convention every other module in this workspace already keeps: the material
 * lives in the PROJECT the host says is open, and the module derives its
 * location from `kehikot.context.projectPath` rather than from the shell that
 * happened to start it.
 *
 * Three things were wrong with the variables, and only the third is about
 * taste:
 *
 *  1. **They are one restart from gone.** `KEHIKKO_THESIS_DIR` vanished on a
 *     restart during a refactor, and this app answered — correctly, and
 *     uselessly — that nothing on this machine held a paper for the thesis.
 *     Every layer reported truthfully and the thesis simply disappeared. The
 *     defaults in `run.sh` were written to paper over that, which put one
 *     person's home directory in a module's start script.
 *  2. **They are per-machine where the fact is per-project.** Which directory
 *     holds a project's paper is a fact about that project, belongs in it, and
 *     travels with it. A shell variable is a fact about a terminal.
 *  3. **This was the one module in the family that never read `projectPath`.**
 *     Notes, checklist and journeys all locate themselves from the open
 *     project; paper did not, so it was the only container on a canvas that
 *     could be showing another project's material and have no way to know.
 *
 * ## Where a paper is: one place
 *
 * **`<project>/.kehikot/paper/<epic>/main.tex`.** That is the whole rule. It is
 * found with `moduleDir(projectPath, ID)` — the same helper every other module
 * in this family uses to find its own folder — so this module now locates
 * itself the way its siblings do rather than by a scheme of its own.
 *
 * ## What was here before, and why one rule replaced two
 *
 * There was a DEFAULT and an EXCEPTION. The default was
 * `<project>/data/papers/<epic>/`, which the host project already had; the
 * exception lived in `<project>/.kehikot/paper/papers.json` and said where a
 * paper was when it was somewhere else — `{"papers": {"thesis": "."}}` for a
 * thesis, where the paper IS the project.
 *
 * It was config that grows by one entry every time somebody's layout does not
 * match a guess, and worse than that: there were two roads to a paper, and
 * reading either one alone did not tell you which had applied. The user's
 * objection was the right one — writing special exceptions for how things work
 * between projects is not sustainable.
 *
 * So there are no exceptions, because there is nothing to be an exception TO.
 * A paper goes where every other module's material for a project goes, in the
 * folder named after the module that owns it, and a project with an unusual
 * layout moves its files rather than declaring itself special.
 *
 * ## The thing that argument had to answer
 *
 * The comment that stood on `PAPERS_DIR` said `.kehikot/paper/` holds a POINTER
 * and never a paper, because `.kehikot/<module>/` is a program's working
 * material in somebody's repository and a paper is the opposite — the thing the
 * person is writing, with its own history.
 *
 * That was a real argument and it was overtaken rather than ignored. What made
 * it true was that `.kehikot/` was IGNORED by git, so a paper in there would
 * have been a thesis with no history. Whether that folder is committed is a
 * per-project setting now — a checkbox in the host, one writer, see
 * `shareKehikot` in the host's `server/projects.ts` — so the folder is no
 * longer a synonym for "not the project's". A project whose papers live here
 * keeps `.kehikot/` in its history, and the setting is where that is said.
 *
 * ## What is NOT here: a default project
 *
 * `null` in, nothing out. No `process.cwd()`, which is this module's own
 * directory; no "the only project that has papers", which is right until there
 * are two; no compiled-in path, which is the line that made the program this
 * was extracted from one person's app. A module with no project has nowhere to
 * read, that is an ordinary state, and the page has a screen for it. The
 * protocol package's `kehikotDir` makes this argument first and this file is
 * not going to reach a different conclusion.
 *
 * ## This module is no longer read-only, and that is worth saying at the top
 *
 * It was, apart from `startPaper`, and several essays here leaned on it: a
 * reader that has never written cannot have a bug that destroys somebody's
 * afternoon. There are two writers now, and the second one is the serious one.
 * `startPaper` makes a file where there was none and refuses if anything is
 * already there, so the worst it can do is nothing. `writeRange` REPLACES BYTES
 * IN A FILE SOMEBODY IS WRITING, which is the one operation in this repository
 * that can destroy work.
 *
 * It is fenced by everything `startPaper` is fenced by — the slug, the paper's
 * own root, `confine` — plus two of its own:
 *
 *  - **It never creates.** The file must be there already and must be a file.
 *    A write door that can bring a path into being is a write door that can be
 *    talked into planting one.
 *  - **It refuses a file that changed under it.** The caller says what it
 *    believed the file was and this re-reads and compares before it splices.
 *    See the essay on `writeRange`, which is mostly about that, because the
 *    section at the top of this file — nothing is cached, because a paper is
 *    being edited WHILE this is running — is precisely the statement that
 *    somebody else may be in the file, and a blind range-replace against a file
 *    somebody else has edited is the worst thing this module could learn to do.
 */

/**
 * Where a project keeps its papers.
 *
 * Not a string joined onto the project here: `moduleDir` is what knows the
 * folder's name, derives it from this module's id, and refuses an id it will
 * not join onto somebody's root. This module spent a version deciding that for
 * itself and was the only one that did.
 */
function papersDir(project: string): string {
  return moduleDir(project, ID) as string
}

/** A directory holding one paper: a `main.tex` and whatever it includes. */
export interface PaperRoot {
  /** The slug this paper answers to on the wire. */
  epic: string
  /** The directory `main.tex` sits in. Every path is confined to THIS. */
  dir: string
  /** Which files the document is made of and where each one's own names resolve. See `Layout`. */
  layout: Layout
}

/**
 * Which files a paper's document is made of, in reading order, and the folder each one's relative names
 * (`\input`, `\includegraphics`, a `.bib`) resolve against.
 *
 * ## One paper per project, on the tree of spaces
 *
 * Once the host has moved a project to the tree of spaces (`projectOnTree`), the project has ONE paper.
 * Root's folder (`.kehikot/modules/paper/`) holds its frame, `frame.tex`: the one preamble every section
 * is typeset under, from `\documentclass` to `\begin{document}`. Every space — Root among them — keeps its
 * own text in its own folder, `<space>/modules/paper/section.tex`, with whatever that text names beside it.
 * The sections are read in the tree's order, each under a heading that is the space's name at the level
 * its depth gives (`headingLevel`): the same rule at every depth.
 *
 * Every file of that paper is named relative to the project's `.kehikot/` — `modules/paper/frame.tex`,
 * `spaces/auth/modules/paper/section.tex` — which is `dir` here and the spelling `spaceOfKehikotPath` reads,
 * so which space a file is a section of is never a second rule. A section names its own files relative to
 * its own folder, as LaTeX's `import` package has it, which is how the build includes it.
 *
 * ## The paper of an epic, before the tree
 *
 * In a project not on the tree (an older host, a project not moved), each epic's paper is its own folder,
 * `.kehikot/paper/<epic>/`, made of `main.tex` and what it includes, as it always was: one entry, read
 * from its own folder.
 */
export interface Layout {
  /** The file whose preamble the document has: `main.tex` of an epic's paper, Root's `frame.tex` on the tree. */
  frame: string
  /** The folder the frame's own names resolve against, relative to the paper's root: `''` or `modules/paper`. */
  frameBase: string
  /** The sections after the frame, in reading order — each space's front part, its sub-spaces', then its back part —
      each one's file, its folder, and the heading it is read under (a back part has none). */
  sections: { file: string; base: string; heading: { level: number; text: string } | null }[]
  /** Every folder the paper's files may be in, relative to the paper's root. `''` is all of it. */
  folders: string[]
}

/** The layout of an epic's paper: `main.tex`, its own folder, nothing more. */
const ONE_FOLDER: Layout = { frame: 'main.tex', frameBase: '', sections: [], folders: [''] }

/** Root's frame on the tree: the one preamble. */
export const FRAME = 'frame.tex'
/** A space's own text on the tree, in its own folder: its front part, read before its sub-spaces. */
export const SECTION = 'section.tex'
/** A space's back part, read after all its sub-spaces: where a bibliography goes. Optional, at every depth. */
export const BACK = 'back.tex'

export { PROJECT_PAPER, filesOfSpace }

/**
 * The name a paper is asked for by, as the paper answers to it: on the tree the project's one paper,
 * whatever epic was said (a page standing at Root says none); before it, the epic, when it is one. Null
 * for neither.
 */
export function paperKey(epic: unknown, project: string | null): string | null {
  if (project !== null && projectOnTree(project)) return PROJECT_PAPER
  return isEpic(epic) ? epic : null
}

/**
 * The parser's level for a space's heading: `\section` (2) for a top-level space, one deeper for each
 * level below it, and Root (depth 0) none — Root's own text is the document's. Past `\paragraph` the
 * parser has no level; the build gives those a styled paragraph (`compile/tree.ts`).
 */
export function headingLevel(depth: number): number | null {
  return depth > 0 ? depth + 1 : null
}

/**
 * The project's one paper on the tree: its root (the project's `.kehikot/`, resolved) and its layout, read
 * from the tree the host last said (`treeOf`). Null when the host has said nothing yet, or when Root's
 * folder holds no frame: no paper, the way an epic's folder without `main.tex` is none.
 */
function treePaper(project: string): PaperRoot | null {
  const at = treeOf(project)
  const base = kehikotDir(project)
  const dir = confine(project, KEHIKOT_DIR)
  if (!at || base === null || dir === null) return null
  const folderOf = (node: SubtreeNode): string => (moduleDir(project, ID, node.ids) as string).slice(base.length + 1)
  const there = (file: string): boolean => confine(dir, file) !== null && existsSync(join(dir, file))
  /* THE roll-up of the tree, from the protocol's subtree core, one rule at every depth, Root included: a
     space's front part (`section.tex`, under its heading), then its sub-spaces', then its back part
     (`back.tex`, where a bibliography goes) after all of them. */
  const sections = rollUp<Layout['sections'], Layout['sections']>(
    rooted(at.tree),
    (node) => {
      const file = `${folderOf(node)}/${SECTION}`
      const level = headingLevel(node.depth)
      return there(file) ? [{ file, base: folderOf(node), heading: level === null ? null : { level, text: node.name } }] : []
    },
    (front, children, node) => {
      const back = `${folderOf(node)}/${BACK}`
      return [...front, ...children.flat(), ...(there(back) ? [{ file: back, base: folderOf(node), heading: null }] : [])]
    },
  )
  const folders = flatten(rooted(at.tree)).map(({ node }) => folderOf(node))
  const frameBase = folders[0]!
  const frame = `${frameBase}/${FRAME}`
  const framePath = confine(dir, frame)
  if (!framePath || !existsSync(framePath)) return null
  return { epic: PROJECT_PAPER, dir, layout: { frame, frameBase, sections, folders } }
}

/**
 * The project as this app names it to itself: absolute, real, a directory — or
 * `null`, which is the ordinary state of no project being open.
 *
 * Realpath'd, because everything downstream compares against it. `confine`
 * measures a resolved path against a resolved root, and a root left as whatever
 * string arrived would make every comparison on this machine's `/tmp` — which
 * is `/private/tmp` — fail for a reason nobody could see from either side.
 *
 * Refused rather than guessed at when it is relative: a relative project path
 * would resolve against whatever directory this module was started in, which is
 * this module's own source tree, and the reader would be served the paper app's
 * repository under the name of their project.
 *
 * `null` for every refusal, with no distinction between "no project", "not
 * absolute" and "there is nothing there". This app is read-only and answers on
 * loopback; a caller who can tell those apart can ask this door which
 * directories exist on the disk, one question at a time.
 */
export function projectOf(projectPath: string | null | undefined): string | null {
  if (typeof projectPath !== 'string') return null
  const raw = projectPath.trim()
  if (!raw || !isAbsolute(raw)) return null
  try {
    const real = realpathSync(raw)
    return statSync(real).isDirectory() ? real : null
  } catch {
    return null
  }
}

/**
 * Every paper this project holds.
 *
 * One directory read, and the folder's name is the epic. There is no second
 * source to reconcile with this one and no precedence rule to get wrong —
 * which is the whole of what deleting the pointer file bought.
 *
 * ## A directory with no `main.tex` is not a paper
 *
 * That is what makes an abandoned `.kehikot/paper/some-epic/` an epic with no
 * paper rather than an epic whose paper this app failed to render, and it is
 * what stops an empty folder left by a checkout from putting a button in a
 * picker that could only ever say "nothing here".
 *
 * ## Every root is confined and resolved before it is a root
 *
 * `confine(papers, entry)` rather than `join`, which is also what resolves a
 * symlinked paper directory to what it really is. Every later `confine` inside
 * a root compares against the string this function returned, so a root that was
 * not resolved here is a fence measuring against a path the filesystem does not
 * agree with.
 */
export function roots(project: string | null): PaperRoot[] {
  if (project === null) return []
  if (projectOnTree(project)) {
    const one = treePaper(project)
    return one ? [one] : []
  }
  const papers = confine(project, KEHIKOT_DIR)
  const dir = papers === null ? null : papersDir(project)
  if (dir === null) return []

  let entries: string[] = []
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }

  const out: PaperRoot[] = []
  for (const entry of entries.sort()) {
    /* `isEpic` on a directory name, because it becomes a slug the page and the
       wire both carry. A folder this app accepted that a host would refuse is a
       paper nothing can ever point at. */
    if (!isEpic(entry)) continue
    const at = confine(dir, entry)
    if (!at || !existsSync(join(at, MAIN))) continue
    out.push({ epic: entry, dir: at, layout: ONE_FOLDER })
  }
  return out
}

/**
 * Where this epic's paper would go, whether or not one is there.
 *
 * A path a person can read, copy, and `cd` to. The screen that says "there is
 * no paper here" was a paragraph explaining a convention, which is the wrong
 * shape for the question somebody is actually asking — they want to know where
 * it goes and, most of the time, to put one there. The user's word for the
 * paragraph was "silly", and they were right: a path and a button say it.
 *
 * `null` when there is no project or the epic is not one, because there is no
 * such place then and inventing a plausible-looking path would be worse than
 * saying nothing.
 */
export function whereItWouldGo(epic: string, project: string | null): string | null {
  if (project === null || !isEpic(epic)) return null
  /*
   * `join` and not `confine`, and a test caught the difference.
   *
   * `confine` resolves a real path, which means it answers null for a path that
   * does not exist — and the whole subject here is a directory that does not
   * exist yet, in a project that may have no `.kehikot/paper` at all. Confining
   * would refuse in exactly the case this function was written for: a project
   * that has never held a paper, which is when somebody wants to start one.
   *
   * What makes the shape check enough on its own is that it is the ONLY input.
   * `SLUG` forbids a dot and a slash, so nothing shaped like a traversal can be
   * an epic; the other half of `confine`'s job — resolving symlinks — has
   * nothing to resolve, because there is no entry there to be a symlink. Every
   * path that goes on to be READ still goes through `confine`, in `roots`,
   * against a directory that exists by then.
   */
  return join(papersDir(project), epic)
}

export type Started = { ok: true; dir: string } | { ok: false; why: string }

/**
 * Make the folder for an epic's paper, with a document in it.
 *
 * ## This module was read-only, and this is the one thing it writes
 *
 * Every other door here reads. That was worth keeping and is worth naming when
 * it changes: a reader that has never written cannot have a bug that destroys
 * somebody's afternoon, and every argument in this file about fences was made
 * easier by it. So this is deliberately the narrowest write that answers the
 * question — one directory, one file, and never a second time.
 *
 * ## It refuses rather than overwrites, always
 *
 * If anything is already at that path this returns a refusal and touches
 * nothing, whether that is a paper, a folder somebody made by hand, or a file
 * of the same name. There is no flag to force it. The failure this forecloses
 * is the only one that matters here — a button labelled "start a paper"
 * replacing a paper somebody had already started — and a program that can never
 * do it does not need to be careful about when it does.
 *
 * ## What it writes: a document, a template, or somebody's folder
 *
 * With nothing said it writes what it always has: `\documentclass{article}`, a
 * title taken from the epic, and an empty `document`. It compiles, and there is
 * nothing in it to delete before writing.
 *
 * `from` adds two more starting points and both are still "files put in a
 * folder that did not exist": a built-in from `templates.ts`, or a copy of a
 * folder the person names — see `copyFolder`. Neither converts anything, and
 * neither can be aimed at a paper that is already there.
 */
export type StartFrom = { template: string } | { folder: string }

export function startPaper(epic: string, project: string | null, from?: StartFrom, space: readonly string[] = []): Started {
  if (project !== null && projectOnTree(project)) return startSection(project, space, from)
  const dir = whereItWouldGo(epic, project)
  if (dir === null) return { ok: false, why: 'There is nowhere to start a paper: no project is open.' }
  if (existsSync(dir)) return { ok: false, why: `There is already something at ${dir}.` }

  /* Decided before anything is made, so a template that does not exist or a
     folder that is not a paper leaves no empty directory behind — which
     `roots()` would ignore and the next "start a paper" would then refuse. */
  let files: TemplateFile[] | null = null
  let source: Copyable | null = null
  if (from && 'template' in from) {
    const template = templateById(from.template)
    if (!template) return { ok: false, why: `There is no built-in template called “${from.template}”.` }
    files = template.files(titleFor(epic))
  } else if (from && 'folder' in from) {
    const found = copyable(from.folder)
    if ('why' in found) return { ok: false, why: found.why }
    source = found
  } else {
    files = [
      {
        path: MAIN,
        text: ['\\documentclass{article}', '', `\\title{${epic}}`, '', '\\begin{document}', '', '\\maketitle', '', '\\end{document}', ''].join(
          '\n',
        ),
      },
    ]
  }

  try {
    mkdirSync(dir, { recursive: true })
    const main = join(dir, MAIN)
    /* Checked again after the directory exists, for the reason `makeDir` gives
       in the sibling modules: the only honest moment to ask what is at a path
       is once you are standing on it. */
    if (existsSync(main)) return { ok: false, why: `There is already a ${MAIN} at ${dir}.` }
    if (source) {
      for (const entry of source.entries) {
        const to = join(dir, entry.to)
        mkdirSync(dirname(to), { recursive: true })
        copyFileSync(entry.from, to)
      }
    }
    for (const file of files ?? []) {
      /* Fenced, although every path here was written in `templates.ts`: the
         day a template is loaded from anywhere else, these are the lines that
         stop `../../x` in one from being a write outside the paper. Lexically
         first, because the folder a file goes in has to be MADE before
         `confine` can resolve it, and a folder must not be made on the wrong
         side of the fence in order to find out which side it is on. */
      if (isAbsolute(file.path) || file.path.split('/').some((part) => part === '..' || part === '')) continue
      mkdirSync(dirname(join(dir, file.path)), { recursive: true })
      const to = confine(dir, file.path)
      if (!to) continue
      writeFileSync(to, file.text, 'utf8')
    }
    return { ok: true, dir }
  } catch (error) {
    return { ok: false, why: `That folder could not be made: ${(error as Error).message}` }
  }
}

/**
 * Start a space's section of the project's one paper, on the tree of spaces: the space's own text,
 * `section.tex`, in its own folder, with what the starting point brings beside it — and, when Root's folder
 * has no frame yet, the frame made from the starting point's preamble. The same at every depth, Root
 * included. The starting point is a built-in template, a folder (its `main.tex` split the same way, every
 * other file copied beside the section as it is), or plain text. Refuses, touching nothing, when the space
 * already has a section; never makes a space's folder (`ensureModuleDir`: a space the host has not made is
 * refused). A starting point's preamble is used only for a frame that is not there yet: a section cannot
 * load a package.
 */
function startSection(project: string, space: readonly string[], from?: StartFrom): Started {
  let files: TemplateFile[]
  /* A folder's files, copied as they are beside the section; its `main.tex` is split like a template's. */
  let copied: Copyable['entries'] = []
  if (from && 'template' in from) {
    const template = templateById(from.template)
    if (!template) return { ok: false, why: `There is no built-in template called “${from.template}”.` }
    files = template.files(titleFor(basename(project)))
  } else if (from && 'folder' in from) {
    const found = copyable(from.folder)
    if ('why' in found) return { ok: false, why: found.why }
    const main = found.entries.find((entry) => entry.to === MAIN)
    let text = ''
    try {
      text = main ? readFileSync(main.from, 'utf8') : ''
    } catch (error) {
      return { ok: false, why: `${MAIN} in that folder could not be read: ${(error as Error).message}` }
    }
    files = [{ path: MAIN, text }]
    copied = found.entries.filter((entry) => entry.to !== MAIN && entry.to !== SECTION && entry.to !== BACK)
  } else {
    files = [{ path: MAIN, text: ['\\documentclass{article}', '', `\\title{${basename(project)}}`, '', '\\begin{document}', '', '\\maketitle', '', '\\end{document}', ''].join('\n') }]
  }
  let dir: string
  let rootDir: string
  try {
    dir = ensureModuleDir(project, ID, [...space]) as string
    rootDir = ensureModuleDir(project, ID, []) as string
  } catch (error) {
    return { ok: false, why: `${(error as Error).message} Nothing was started.` }
  }
  if (existsSync(join(dir, SECTION))) return { ok: false, why: `This space already has its section, ${join(dir, SECTION)}.` }
  const main = files.find((file) => file.path === MAIN)?.text ?? ''
  const split = main.indexOf('\\begin{document}')
  const preamble = split === -1 ? main : main.slice(0, split)
  const body = split === -1 ? '' : main.slice(split + '\\begin{document}'.length).replace(/\\end\{document\}[\s\S]*$/, '')
  const titled = /^\s*\\maketitle\s*$/m.test(body)
  const write = (at: string, path: string, text: string): void => {
    if (isAbsolute(path) || path.split('/').some((part) => part === '..' || part === '')) return
    mkdirSync(dirname(join(at, path)), { recursive: true })
    const to = confine(at, path)
    if (to && !existsSync(to)) writeFileSync(to, text, 'utf8')
  }
  try {
    if (!existsSync(join(rootDir, FRAME))) write(rootDir, FRAME, `${preamble.trimEnd()}\n\n\\begin{document}\n${titled ? '\n\\maketitle\n' : ''}\n\\end{document}\n`)
    write(dir, SECTION, `${body.replace(/^\s*\\maketitle\s*$/m, '').trim()}\n`)
    for (const file of files) if (file.path !== MAIN) write(dir, file.path, file.text)
    for (const entry of copied) {
      if (isAbsolute(entry.to) || entry.to.split('/').some((part) => part === '..' || part === '')) continue
      mkdirSync(dirname(join(dir, entry.to)), { recursive: true })
      const to = confine(dir, entry.to)
      if (to && !existsSync(to)) copyFileSync(entry.from, to)
    }
  } catch (error) {
    return { ok: false, why: `That section could not be started: ${(error as Error).message}` }
  }
  return { ok: true, dir }
}

/** How much of somebody's folder is copied. A venue's template is a dozen files; a home directory is not a template. */
const MAX_COPY_FILES = 400
const MAX_COPY_BYTES = 60_000_000
const MAX_COPY_DEPTH = 6

/** Build products and editor litter. A paper started from a folder should not begin with somebody's old `.aux`. */
const NOT_COPIED = /\.(?:aux|log|out|toc|lof|lot|bbl|blg|bcf|fls|fdb_latexmk|synctex\.gz|synctex|run\.xml|nav|snm|vrb|xdv|tmp)$/i

interface Copyable {
  entries: { from: string; to: string }[]
}

/**
 * What would be copied out of a folder the person named, or why nothing will.
 *
 * ## The folder is typed by a person, on this machine, and is only READ
 *
 * It arrives through the ticketed door from this module's own page, so it is
 * the operator naming a directory on their own disk — the same trust as the
 * `?project=` in the address. It is still walked with bounds: not followed
 * through symlinks (a link in a downloaded template pointing at `~` would
 * otherwise be copied into a repository), no dot-entries (`.git` is not part of
 * a template), no build products, and a ceiling on files, bytes and depth so
 * that naming `/` is a sentence and not an afternoon.
 *
 * ## Which file is the paper
 *
 * `main.tex` if the folder has one. Otherwise the ONE `.tex` at its top level
 * that has a `\documentclass` — copied in under the name `main.tex`, because
 * that is the only name this module looks for. Two candidates is a refusal
 * that names them: picking one would be a guess, and the wrong guess is a
 * paper that opens on somebody's sample chapter.
 */
function copyable(folder: string): Copyable | { why: string } {
  const typed = folder.trim()
  if (!typed || !isAbsolute(typed)) return { why: 'A template folder has to be named by its full path, starting with a slash.' }
  const base = real(typed)
  let isDir = false
  try {
    isDir = base !== null && statSync(base).isDirectory()
  } catch {
    isDir = false
  }
  if (base === null || !isDir) return { why: `There is no folder at ${typed}.` }

  const entries: { from: string; to: string }[] = []
  let bytes = 0
  let over = false
  const walk = (dir: string, relative: string, depth: number): void => {
    if (over || depth > MAX_COPY_DEPTH) return
    let names: string[] = []
    try {
      names = readdirSync(dir).sort()
    } catch {
      return
    }
    for (const name of names) {
      if (over) return
      if (name.startsWith('.') || NOT_COPIED.test(name)) continue
      const from = join(dir, name)
      let found
      try {
        found = lstatSync(from)
      } catch {
        continue
      }
      if (found.isSymbolicLink()) continue
      const to = relative ? `${relative}/${name}` : name
      if (found.isDirectory()) walk(from, to, depth + 1)
      else if (found.isFile()) {
        bytes += found.size
        if (entries.length >= MAX_COPY_FILES || bytes > MAX_COPY_BYTES) {
          over = true
          return
        }
        entries.push({ from, to })
      }
    }
  }
  walk(base, '', 0)
  if (over) {
    return {
      why:
        `${typed} holds more than a template would — over ${MAX_COPY_FILES} files or ${Math.round(MAX_COPY_BYTES / 1_000_000)} MB — `
        + 'so nothing was copied. Point at the folder that holds just the paper.',
    }
  }

  if (!entries.some((one) => one.to === MAIN)) {
    const candidates = entries.filter((one) => {
      if (one.to.includes('/') || !one.to.toLowerCase().endsWith('.tex')) return false
      try {
        return statSync(one.from).size <= MAX_TEX_BYTES && /^[^%\n]*\\documentclass/m.test(readFileSync(one.from, 'utf8'))
      } catch {
        return false
      }
    })
    if (candidates.length === 0) {
      return { why: `${typed} has no ${MAIN} and no .tex file with a \\documentclass at its top level, so there is no paper in it to start from.` }
    }
    if (candidates.length > 1) {
      return {
        why:
          `${typed} has no ${MAIN} and ${candidates.length} files that could be the paper (${candidates.map((one) => one.to).join(', ')}). `
          + `Rename the one that is to ${MAIN} and try again.`,
      }
    }
    candidates[0]!.to = MAIN
  }
  return { entries }
}

/**
 * Whether this project has ever been set up for papers.
 *
 * Used for one sentence: "there is no paper for this epic" and "this project
 * keeps no papers" are different things to tell somebody, and an empty list
 * cannot tell them apart.
 *
 * It asks about `.kehikot/paper/` and NOT about `.kehikot/`, and that one
 * character's difference was a real bug. The old version answered true when
 * `.kehikot/` existed at all — which it does in any project where journeys or
 * references has ever saved something — so a project that had never held a
 * paper was told it "keeps papers", and the reader got the terse sentence meant
 * for a project that has papers and none for this epic. It said the wrong one
 * of two sentences whose entire job is to be different.
 */
export function keepsPapers(project: string | null): boolean {
  if (project === null) return false
  /* On the tree, the project keeps a paper when Root's folder holds its frame. */
  if (projectOnTree(project)) return treePaper(project) !== null
  try {
    return statSync(papersDir(project)).isDirectory()
  } catch {
    return false
  }
}

/**
 * The one root an epic's paper is in, or null.
 *
 * A helper rather than three copies of `roots(project).find(…)`, because the
 * three readers below must agree about which directory an epic means. Two of
 * them disagreeing would not be a crash: it would be `read_source` opening a
 * file out of one paper while the page beside it renders another, both of them
 * answering confidently.
 *
 * Exported because `git.ts` needs the directory a paper actually IS, and
 * `whereItWouldGo` is deliberately the wrong answer for that: it joins a path
 * without resolving it, because it is about a place that may not exist yet.
 * This one resolves, confines, and answers null for a paper that is not there —
 * which is exactly what something about to run git in a directory has to know.
 */
export function paperRoot(epic: string, project: string | null): string | null {
  return paperAt(epic, project)?.dir ?? null
}

/**
 * Whether a write a watcher saw, at `name` under the paper's root, is the paper's: anything in an epic's own
 * folder; on the tree, only a file under a `modules/paper/` folder at any depth (`spaceOfKehikotPath`), never
 * another module's file in `.kehikot/`. A write the watcher could not name counts, since it may be one.
 */
export function writesPaper(layout: Layout, name: string | null): boolean {
  if (layout.frameBase === '' || !name) return true
  return spaceOfKehikotPath(name)?.module === moduleFolder(ID)
}

/** The same, with the paper's layout: which files its document is made of. */
export function paperAt(epic: string, project: string | null): PaperRoot | null {
  const key = paperKey(epic, project)
  return roots(project).find((r) => r.epic === key) ?? null
}

/**
 * A slug, checked before it is put in a path.
 *
 * This arrives over the wire, from a host, from a URL, or from an agent on the
 * MCP door — three callers and none of them this program. `../../.ssh/id_rsa`
 * is a string, and joining it onto a directory is how "read the open epic's
 * paper" becomes "read anything on this disk". The shape is the check, it is
 * applied before any filesystem call, and it refuses identically whether or not
 * the epic exists: a refusal that arrived faster for a real slug than for an
 * invented one would answer the question it was refusing to answer.
 *
 * The shape check is not the only fence — see `confine` — because a shape check
 * alone has been wrong before on case-insensitive filesystems and under
 * symlinks, and one fence with a hole in it is worse than two.
 */
const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/

export function isEpic(value: unknown): value is string {
  return typeof value === 'string' && SLUG.test(value)
}

/**
 * Resolve a path inside the papers directory, or refuse.
 *
 * The second fence. `SLUG` already forbids a dot and a slash, so nothing shaped
 * like a traversal reaches here — but the include targets inside a `.tex` file
 * do NOT go through `SLUG`, because `\include{chapters/3_methods}` legitimately
 * contains a slash, and an author can write `\include{../../../../etc/passwd}`
 * as easily as anything else. That is not a hostile-author threat model; it is
 * a typo one. Either way the answer is the same: resolve the real path and
 * refuse anything that did not land underneath the root.
 *
 * `realpathSync` on the root as well as on the target, because a symlink inside
 * the tree pointing out of it resolves after a plain `resolve()` has already
 * declared the string safe — and on the root because the answer has to be
 * compared against a real path, and `/tmp` is `/private/tmp` on the machine
 * this workspace's tests run on.
 *
 * ## The leaf may not exist, and that used to be the hole
 *
 * `realpathSync` throws ENOENT for a path whose last component is not there,
 * and a missing leaf is an ordinary state here: `readPaper` asks about
 * `chapters/3_methods.tex` before it knows whether the author has written it,
 * and reports "is not on disk here" — which it can only do if this function
 * hands back a path for the read to fail on. So the throw cannot simply be a
 * refusal.
 *
 * What it used to be instead was a LEXICAL fallback: the unresolved `target`
 * compared, as a string, against the realpath'd root. That blesses a path the
 * filesystem would send somewhere else. Plant a directory symlink inside the
 * root pointing out of it — `<root>/out -> /somewhere/else` — ask for
 * `out/ghost.tex`, and the string starts with the root, so the fence said yes
 * about a path resolving into `/somewhere/else`. Nothing was served through it
 * only because `readFileSync` threw on the next line. That is not a fence; it
 * is a fence with a note asking the next operation to please fail. The day
 * somebody adds an `existsSync`, a write, or any call happy to CREATE the
 * missing leaf, the escape is real, and the reviewer who checked this function
 * would have read the comment above promising the parent was resolved.
 *
 * So the leaf is split off and the PARENT is realpath'd — a real directory,
 * whose symlinks resolve — and the check is made against the answer. A parent
 * that cannot be realpath'd either is refused outright: this program has
 * nothing to say about a path two components deep in a directory that is not
 * there.
 *
 * The explorer's `tree/confine.ts` reached the same rule from the other end and
 * refuses anything it cannot realpath at all, which it can afford because it
 * only ever asks about things it has just listed. Two modules implementing "the
 * fence" two different ways is how one of them ends up wrong — this one did —
 * and the answer is one implementation in `kehikot-module-protocol` that both
 * import. That is not done here on purpose: another agent is in that package as
 * this is written, and a shared fence landed by two hands at once is the worst
 * possible file to have a merge conflict in. It is the next move, and this
 * comment is the note that says so.
 *
 * A refusal is always `null`, with no distinction between "outside", "not
 * there" and "cannot be read". Three refusals is an existence oracle: a caller
 * that can tell them apart can probe for files it is not allowed to see, one
 * question at a time.
 */
export function confine(root: string, relative: string): string | null {
  const target = resolve(root, relative)
  const realRoot = real(root)
  if (realRoot === null) return null

  const realTarget = real(target)
  if (realTarget !== null) return inside(realRoot, realTarget) ? realTarget : null

  /* The leaf is not on disk. Everything ABOVE it must still be, and must still
     land under the root once its symlinks are followed. */
  const parent = dirname(target)
  /* `dirname('/')` is `'/'`. Without this a target at the filesystem root would
     ask the same question forever, or answer it about itself. */
  if (parent === target) return null
  const realParent = real(parent)
  if (realParent === null) return null
  if (!inside(realRoot, realParent)) return null
  return join(realParent, basename(target))
}

/**
 * Whether `path` is `root` or sits beneath it, as directories rather than as
 * strings.
 *
 * The separator is not decoration: `'/paper-evil'.startsWith('/paper')` is
 * true, and a prefix check without it is written by somebody thinking about
 * directories while the language thinks about characters. The root is allowed
 * as itself because `confine(dir, '.')` — which `roots()` uses to resolve a
 * root against itself — asks exactly that question.
 */
function inside(root: string, path: string): boolean {
  if (path === root) return true
  return path.startsWith(root.endsWith(sep) ? root : root + sep)
}

/**
 * `realpathSync`, or null.
 *
 * A throw here is ENOENT, EACCES or ELOOP, and all three mean the same thing to
 * this program: it is not going to read that. Telling them apart on the way out
 * is the oracle `confine` refuses.
 */
function real(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

export { filesOf, packageSaid }

export const MAIN = 'main.tex'

/**
 * Where a paper lives, spelled once, for the sentences that have to say it.
 *
 * Derived from the same `moduleFolder` that builds the real path rather than
 * written out, so a screen cannot end up naming a directory this module does
 * not read. The old sentences said `data/papers/<epic>/main.tex` in four
 * places, and they were the last things still saying it.
 */
export const PAPERS_AT = `${KEHIKOT_DIR}/${moduleFolder(ID)}`

/**
 * How much of one file will be read.
 *
 * The parser is linear in the source and the papers here are tens of
 * kilobytes, so this is a bound and not a budget. It exists because the
 * directory is somebody else's and a `main.tex` that is actually a 4GB core
 * dump should produce a refusal rather than an out-of-memory in a dev server.
 */
const MAX_TEX_BYTES = 4_000_000

/** How deep an `\input` inside an `\input` is followed. A thesis is three; a loop is caught before this by name. */
const MAX_INCLUDE_DEPTH = 8

/** One epic's paper, as little as `list_papers` needs to name it. */
export interface PaperBrief {
  epic: string
  /** `\title{…}` from the preamble, when it says one. Never invented. */
  title: string | null
  /** How many `.tex` files the paper is made of, main included. */
  files: number
  bytes: number
}

/** A block, plus which file it came out of — offsets are per-file. */
export type PlacedBlock = Block & { file: string }

export interface Paper {
  epic: string
  /**
   * The directory `main.tex` sits in, absolute, on this machine.
   *
   * ## Why a page needs the root at all
   *
   * Every offset in this structure is per-file and every `file` on a block is
   * RELATIVE to this — `chapters/2_bridge.tex` — which is right for everything
   * inside this app: the fence in `confine` resolves against the root, the
   * reader draws the relative name, and nothing here has to care where the
   * folder is.
   *
   * It stops being enough the moment the page says where somebody is pointing
   * to anybody else. The protocol is explicit that a `passage.path` should be
   * ABSOLUTE, because that is the only spelling two modules can agree on
   * without sharing a root, and it is right: a notes module handed
   * `chapters/2_bridge.tex` would have to guess which of the eleven projects on
   * this machine that is relative to, and a guess that lands on the wrong
   * project's identically-named chapter is worse than no answer.
   *
   * So the root travels with the paper, and the page joins the two. It is the
   * root this app was CONFIGURED with — an environment variable somebody set on
   * purpose — and never anything a reader typed, so publishing it discloses
   * where the operator put their papers and nothing else.
   */
  dir: string
  title: string | null
  author: string | null
  /** Every block in reading order, `\include` expanded in place. */
  blocks: PlacedBlock[]
  /** The headings, flattened, for the section list. */
  outline: { id: string; level: number; text: string }[]
  /** Every file that was opened, in the order it was reached. */
  files: string[]
  /**
   * What each of those files WAS when this read opened it, as a hash.
   *
   * ## This is the field the write door stands on
   *
   * Every offset in this structure describes the bytes that were on disk at the
   * moment of this read. A page holding this paper and asking to replace bytes
   * 4120–4380 of a chapter is making a claim that is only true of that version
   * of the file, and this is the evidence it sends back to prove which version
   * it meant — see `writeRange`, which refuses when the file no longer hashes
   * to what the caller was given.
   *
   * ## Why a hash and not `sourceLength`
   *
   * `ParsedDocument.sourceLength` exists and its comment says "for staleness
   * checks", and it is not enough. Length is blind to every edit that does not
   * change it, and the edits this module has to survive are exactly those: an
   * author fixing a typo in a real editor, an agent rewriting a sentence, this
   * app's own door writing four characters over four other characters from a
   * second container. Two of those are same-length rewrites almost by
   * construction — a spelling correction usually is — and a length check would
   * wave every one of them through and splice into a file whose bytes had moved
   * underneath the offsets.
   *
   * SHA-256 over the file's bytes, which costs microseconds on the tens of
   * kilobytes a paper actually is, and the collision this would need in order
   * to be wrong is not something a text editor produces by accident.
   *
   * Keyed by the same relative path as `files`, so the two cannot describe
   * different sets, and computed from the bytes as read rather than from the
   * decoded string, so nothing in the round trip through UTF-16 can make a file
   * hash differently here than it does at the door.
   */
  hashes: Record<string, string>
  /** Every `\includegraphics` target the paper names, in document order. */
  figures: string[]
  /**
   * How each file but `main.tex` is pulled in: by which file, with which
   * command, and under the name that command was given.
   *
   * It is what decides whether a picked part can be compiled on its own:
   * LaTeX's `\includeonly` filters the files `main.tex` pulls in with
   * `\include`, and no others (`compile/part.ts`). `as` is the argument as it
   * was written, because `\includeonly` matches it letter for letter.
   */
  pulls: Record<string, Pull>
  /** `main.tex` narrows itself with an `\includeonly` of its own, which would overrule one given from outside. */
  narrowsItself: boolean
  /**
   * The files of the paper's other builds — another root beside `main.tex`, such as a submission's
   * `main_tuni.tex`, and what it names (`othersOf`). Not in the reading view; a file of the paper for
   * everything else: opened, suggested about, written and reviewed like one. In `hashes` too.
   */
  others: string[]
  /**
   * Which build each of `others` is of: the root that reaches it (`main_tuni.tex` for its
   * abstracts, and for itself). What the page says beside a change to one, so that a suggestion on a
   * file the PDF on show does not print is told apart, and not taken for one that went missing.
   * Optional: a paper read by an older server, or built in a test, says nothing of it.
   */
  builds?: Record<string, string>
  /**
   * Preamble lines that clashed when a project's papers were moved into its one paper on the tree of
   * spaces, as the frame still lists them for the person to settle (`clashesIn`): each one as it was
   * written, with the paper it came from. Empty when there are none, or none are left. Optional, like `builds`.
   */
  clashes?: string[]
}


/** The first line of the block in a frame that lists the preamble lines to settle; written by the move (`move.ts`). */
export const CLASHES_BEGIN = '% Kehikot: these preamble lines clashed when the papers were moved into one. Settle each, then delete this block.'
/** Its last line. */
export const CLASHES_END = '% Kehikot: end of the lines to settle.'

/**
 * The lines a frame still lists to settle: everything between `CLASHES_BEGIN` and `CLASHES_END`, without
 * the comment mark. The person settles them by editing the frame and deleting the block; the Inbox item
 * that asks for it stands as long as the block does.
 */
export function clashesIn(source: string): string[] {
  const lines = source.split('\n').map((line) => line.trimEnd())
  const from = lines.indexOf(CLASHES_BEGIN)
  if (from === -1) return []
  const to = lines.indexOf(CLASHES_END, from + 1)
  return lines
    .slice(from + 1, to === -1 ? undefined : to)
    .map((line) => line.replace(/^%\s?/, ''))
    .filter((line) => line.trim() !== '')
}


export interface Pull {
  by: string
  with: string
  as: string
}

/**
 * What a file was, as one comparable string.
 *
 * Spelled once, because the read and the write both compute it and a hash
 * computed two ways is not a check — it is a check that passes until somebody
 * changes one of the two.
 */
export function hashOf(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Every epic under the papers directory that actually has a paper.
 *
 * A subdirectory with no `main.tex` is not listed. That is a judgement rather
 * than an oversight: the folder is in somebody's own repository and they move
 * things around in it, and an empty folder left behind by a `git checkout` is
 * not an epic whose paper this app failed to render — it is an epic with no paper, and the
 * picker offering a button that could only ever say "nothing here" would be
 * offering a way to be disappointed.
 *
 * Sorted by slug so the list is stable between calls. A picker that reordered
 * itself on every read looks like a page that is flickering.
 *
 * Per project, and with no default. `listPapers(null)` is an empty list and
 * never "every paper on this machine": there is no such thing any more, and
 * there was never a caller who wanted one.
 */
export function listPapers(project: string | null): PaperBrief[] {
  const out: PaperBrief[] = []
  for (const root of roots(project)) {
    /* One unreadable paper must not make the other ten unreachable: `walk`
       answers null for it and the list goes on. */
    const walked = walk(root.dir, root.layout)
    if (!walked) continue
    out.push({
      epic: root.epic,
      title: braced(walked.source, 'title'),
      /* The files `readPaper` would open, counted by the walk `readPaper`
         makes. This used to be one plus the `\include`s written in `main.tex`
         — a count of names rather than of files — and it said 2 for a paper
         whose chapter `\input`s a table, which the reader opens 3 files of. */
      files: walked.files.length,
      bytes: walked.bytes,
    })
  }
  return out
}

/**
 * `\title{…}` and `\author{…}`, read off the raw source.
 *
 * Off the SOURCE rather than off the parsed blocks, because both live in the
 * preamble and the parser deliberately folds the whole preamble into one opaque
 * block — nobody wants `fontspec` setup in a reading view. The two facts a
 * reader does want out of it are these, so they are lifted here rather than by
 * teaching the parser about a preamble it is right to ignore.
 *
 * Brace-matched rather than regexed to a closing `}`, because a title
 * containing a braced group (`\title{The \emph{one} rule}`) would otherwise be
 * cut at the first inner brace and the page would show half a title with no
 * sign that it was half of one.
 */
function braced(source: string, command: string): string | null {
  const at = source.indexOf(`\\${command}{`)
  if (at === -1) return null
  let depth = 0
  for (let i = at + command.length + 1; i < source.length; i += 1) {
    const c = source[i]
    if (c === '\\') {
      i += 1
      continue
    }
    if (c === '{') depth += 1
    else if (c === '}') {
      depth -= 1
      if (depth === 0) {
        const raw = source.slice(at + command.length + 2, i)
        /* Markup reduced to prose so that a title in the picker and the same
           title in the reading view read as one string.

           An approximation of `parseInline`, and knowingly a coarser one than
           it was: the parser learned accent escapes and these four replacements
           did not, so `\title{Tiivistelm\"a}` would now read `Tiivistelmä` in
           the reading column and `Tiivistelm\"a` here. The divergence is left
           standing on purpose. The proper fix is to route this through
           `parseInline` — these regexes already disagree with it about
           citations, refs and comments — but that would change the rendered
           title of every paper on this machine to close a gap no title in the
           corpus falls into, and a picker that silently renames somebody's
           document is a worse surprise than one showing two characters of TeX.
           What it does NOT do is eat the accent, which is the property that
           matters: whoever meets it can see what happened. The first accented
           title in this corpus is the moment to do it properly here, rather
           than to add a fifth regex. */
        const text = raw
          /* `\\` is a line break in a title, not a command — the loop above
             skips it as an escape, so it survives to here and would otherwise
             be printed literally in the picker. The thesis on this machine has
             two of them in `\title{}`. A break becomes a space, because the
             picker's title is one line. */
          .replace(/\\\\/g, ' ')
          .replace(/\\[a-zA-Z]+\s*/g, '')
          .replace(/[{}]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
        return text || null
      }
    }
  }
  return null
}

/** A paper's files, opened and folded into reading order: what `walk` found. */
interface Walked {
  /** `main.tex`, decoded. */
  source: string
  /** The size of `main.tex` on disk. */
  bytes: number
  /** Every block in reading order, each with the file it came out of. Refs and citations not yet resolved. */
  blocks: PlacedBlock[]
  /** Every file that was opened, in the order it was reached. `main.tex` first. */
  files: string[]
  /** What each of those files was when it was opened. The same keys as `files`. */
  hashes: Record<string, string>
  /** How each file but `main.tex` was pulled in. See `Paper.pulls`. */
  pulls: Record<string, Pull>
  narrowsItself: boolean
  /** The files of the paper's other builds (`othersOf`), in name order. Hashed in `hashes` too. */
  others: string[]
  /** The root of another build each of those is reached from. See `Paper.builds`. */
  builds: Record<string, string>
}

/** How many `.tex` files of a paper's folder are looked at for other builds, and how deep. */
const MAX_SCANNED_TEX = 400
const MAX_SCAN_DEPTH = 4

/**
 * The files of the paper's OTHER builds (#71): what `main.tex` does not reach and a suggestion may
 * still be about.
 *
 * A paper may be built more than one way from one folder: `main.tex` is the one this module reads
 * and compiles, and a `main_tuni.tex` beside it is the submission, made with a university's template,
 * that loads `abstract_en.tex` and `abstract_fi.tex` through the template's own `\abstract{…}`. Those
 * files are the paper as much as a chapter is, and a change to them was a change nobody could review.
 *
 * So every `.tex` file in the folder that starts a document (`\documentclass` on a line that is not
 * a comment) is a root, and every file a root names in braces — `\input{f}`, `\include{f}`, a
 * template's `\abstract{f}`, written with or without `.tex` — that is a `.tex` file in the folder is
 * one of its files, and so on down, to the same depth as the main walk. Nothing outside the folder:
 * every name goes through `confine`, and a symbolic link is not followed. A file lying in the folder
 * that no root names is still not the paper (the rule `readSource` gives).
 *
 * They are not folded into the reading view, which stays `main.tex`'s document; they are files the
 * editor can open, a suggestion can be filed on and accepted into, and review compares.
 */
function othersOf(root: string, taken: ReadonlySet<string>, hashes: Record<string, string>, builds: Record<string, string> = {}, folders: readonly string[] = ['']): string[] {
  const texs: string[] = []
  const scan = (dir: string, relative: string, depth: number): void => {
    if (depth > MAX_SCAN_DEPTH || texs.length >= MAX_SCANNED_TEX) return
    let names: string[] = []
    try {
      names = readdirSync(dir).sort()
    } catch {
      return
    }
    for (const name of names) {
      if (texs.length >= MAX_SCANNED_TEX) return
      if (name.startsWith('.') || name === 'node_modules') continue
      const at = join(dir, name)
      let found
      try {
        found = lstatSync(at)
      } catch {
        continue
      }
      if (found.isSymbolicLink()) continue
      const to = relative ? `${relative}/${name}` : name
      if (found.isDirectory()) scan(at, to, depth + 1)
      else if (found.isFile() && name.endsWith('.tex')) texs.push(to)
    }
  }
  /* Only the paper's own folders: on the tree, `.kehikot/` holds every other module's files too. */
  for (const folder of folders) scan(folder ? join(root, folder) : root, folder, 0)

  const read = new Map<string, string | null>()
  const readOne = (file: string): string | null => {
    if (read.has(file)) return read.get(file)!
    let text: string | null = null
    const path = confine(root, file)
    try {
      if (path && statSync(path).isFile() && statSync(path).size <= MAX_TEX_BYTES) {
        const bytes = readFileSync(path)
        text = bytes.toString('utf8')
        hashes[file] = hashOf(bytes)
      }
    } catch {
      text = null
    }
    read.set(file, text)
    return text
  }
  const known = new Set(texs)
  /* What a file names in braces that is a `.tex` file of the folder. Comments are not read. */
  const named = (source: string): string[] => {
    const out: string[] = []
    for (const line of source.split('\n')) {
      const code = line.replace(/(^|[^\\])%.*$/, '$1')
      for (const m of code.matchAll(/\{\s*([\w./-]+?)\s*\}/g)) {
        const name = m[1]!.replace(/^\.\//, '')
        const file = name.endsWith('.tex') ? name : `${name}.tex`
        if (known.has(file) && !out.includes(file)) out.push(file)
      }
    }
    return out
  }

  const others = new Set<string>()
  const follow = (file: string, depth: number, by: string): void => {
    const source = readOne(file)
    if (source === null) return
    others.add(file)
    builds[file] = by
    if (depth >= MAX_INCLUDE_DEPTH) return
    for (const next of named(source)) if (!taken.has(next) && !others.has(next)) follow(next, depth + 1, by)
  }
  for (const file of texs) {
    if (taken.has(file) || others.has(file)) continue
    const source = readOne(file)
    if (source !== null && /^[^%\n]*\\documentclass\b/m.test(source)) follow(file, 0, file)
  }
  /* Read and not kept: a root's hash is only for the files that are the paper. */
  for (const file of read.keys()) if (!others.has(file)) delete hashes[file]
  return [...others].sort()
}

/**
 * The one walk of a paper's includes.
 *
 * ## One, because it was three
 *
 * `readPaper` followed every `\input` to any depth. `hashesOf` spelled the
 * same recursion a second time, with a parse that had not been handed the
 * paper's macros. `listPapers` did not recurse at all: it counted the
 * `\include`s WRITTEN in `main.tex`, so a paper whose chapter `\input`s a
 * table was "2 files" in the list and three in the reader — and a missing
 * target was counted where the reader counts none. Three spellings of "which
 * files is this paper made of" are three chances to disagree, and the page
 * compares two of them against each other every few seconds to learn that a
 * file moved. So there is this function, and all three call it.
 *
 * ## The walk
 *
 * `main.tex`, then every `\include`, `\input` and `\subfile` the parser
 * reports as a block, folded in where it stands, to any depth.
 *
 * It used to be one level: `main.tex` includes a chapter and the chapter's
 * own `\input{chapters/tables/results}` stayed a block saying "include". That
 * was survivable while this module only DREW a paper. It is not now that the
 * page edits one: a file the paper is really made of, that this list does not
 * name, is a file the editor cannot open, the write door refuses, and a
 * compile error cannot be pressed through to.
 *
 * Two fences on the walk itself. `seen` stops a file that includes itself, or
 * two that include each other, from being read forever — TeX would stop that
 * with an error and this must at least stop. `MAX_INCLUDE_DEPTH` is the bound
 * for everything else. A target is resolved against the paper's ROOT and
 * never against the file that names it, because that is what TeX does:
 * `\input{chapters/b}` inside `chapters/a.tex` means `<root>/chapters/b.tex`.
 * And every path goes through `confine`, so nothing outside the paper's
 * folder is opened whatever the source says.
 *
 * ## `\IfFileExists`
 *
 * `\IfFileExists{f}{\input{f}}{}` is how a paper pulls in a part that a script
 * may or may not have produced yet. The parser resolves it — see
 * `parseBlocks` — and asks here whether `f` exists, since it reads no disk.
 * It is answered with the same fence as an include: a target outside the
 * root does not exist as far as this paper is concerned. LaTeX looks for the
 * name as written and then with `.tex` added, and so does this. The true
 * branch is read only when the file is there; otherwise the false branch is,
 * which is what the engine compiles.
 *
 * ## The macros come out of `main.tex` and are handed to every file
 *
 * They have to be, and the reason is a one-line bug that looks like a
 * rendering problem: `\gh`, `\mr` and `\work` are defined in the preamble of
 * the main file and used almost exclusively inside `chapters/*.tex`, which
 * have no preamble of their own. A chapter parsed on its own terms finds no
 * definitions, falls back to "drop the wrapper, keep the argument", and
 * renders every reference in the paper as a naked number — `111` where the
 * PDF says `gh#111`. See the essay on `Macro` in the parser.
 *
 * `null` when `main.tex` is not there, is over the size bound or cannot be
 * read. A chapter whose bytes cannot be read is not a file of the paper: it
 * is absent from `files` and `hashes` alike and its include stays a block
 * saying which file was not there — a sentence a reader can act on, where
 * silently skipping it would present a paper with a hole in it as complete.
 */
function walk(root: string, layout: Layout = ONE_FOLDER): Walked | null {
  const MAIN = layout.frame
  const main = confine(root, MAIN)
  if (!main || !existsSync(main)) return null

  let source: string
  let size: number
  const hashes: Record<string, string> = {}
  try {
    size = statSync(main).size
    if (size > MAX_TEX_BYTES) return null
    /* The bytes, hashed, and only then decoded. Reading the string and encoding
       it again to hash it would be a hash of what this program made of the file
       rather than of the file, and the two differ for anything that is not
       valid UTF-8 — which would then hash differently at the write door and
       refuse an edit for a reason nobody could see. */
    const bytes = readFileSync(main)
    hashes[MAIN] = hashOf(bytes)
    source = bytes.toString('utf8')
  } catch {
    return null
  }

  /* A name as a file of the paper, from the folder it is named in; null when it is outside the paper's folders. */
  const named = (base: string, target: string): string | null => {
    const name = base ? posix.join(base, target) : target
    return layout.folders.some((folder) => folder === '' || name.startsWith(`${folder}/`)) ? name : null
  }
  const existsIn = (base: string) => (target: string): boolean => {
    for (const one of target.endsWith('.tex') ? [target] : [target, `${target}.tex`]) {
      const name = named(base, one)
      const path = name === null ? null : confine(root, name)
      if (path && existsSync(path)) return true
    }
    return false
  }

  const macros: ReadonlyMap<string, Macro> = findMacros(source)
  const parsed = parseLatex(source, MAIN, macros, existsIn(layout.frameBase))
  const blocks: PlacedBlock[] = []
  const files: string[] = [MAIN]

  const seen = new Set<string>([MAIN])
  const pulls: Record<string, Pull> = {}
  let narrowsItself = false
  const fold = (from: readonly Block[], file: string, depth: number, base: string): void => {
    for (const block of from) {
      if (block.kind !== 'include') {
        /* A figure's files are named from the folder of the text that names them: of the paper, here. */
        if (block.kind === 'figure' && base) blocks.push({ ...block, graphics: block.graphics.map((one) => named(base, one) ?? one), file })
        else blocks.push({ ...block, file })
        continue
      }
      /* The parser reports `\includeonly{…}` as an include too. Read as it
         always was; that the paper has one is worth knowing. */
      if (block.via === 'includeonly' && file === MAIN) narrowsItself = true
      const inPaper = named(base, block.target.endsWith('.tex') ? block.target : `${block.target}.tex`)
      const relative = inPaper ?? block.target
      const child = inPaper !== null && depth < MAX_INCLUDE_DEPTH && !seen.has(inPaper) ? confine(root, inPaper) : null
      let chapter: ParsedDocument | null = null
      if (child && existsSync(child)) {
        try {
          if (statSync(child).size <= MAX_TEX_BYTES) {
            const bytes = readFileSync(child)
            chapter = parseLatex(bytes.toString('utf8'), relative, macros, existsIn(base))
            hashes[relative] = hashOf(bytes)
          }
        } catch {
          chapter = null
        }
      }
      if (!chapter) {
        blocks.push({
          ...block,
          kind: 'unknown',
          raw: seen.has(relative)
            ? `\\include{${block.target}} — this file is already part of the paper, so it is not read a second time.`
            : `\\include{${block.target}} — this file is named by the paper and is not on disk here.`,
          file,
        } as PlacedBlock)
        continue
      }
      seen.add(relative)
      files.push(relative)
      pulls[relative] = { by: file, with: block.via ?? 'input', as: block.target }
      /* A chapter file has no preamble of its own; when the parser reports one
         it is because the file opens with a comment run before any command, and
         folding that away would drop the provenance note the author wrote at
         the top of the chapter. Comments survive; a real preamble cannot occur
         here because `\begin{document}` cannot. */
      fold(chapter.blocks, relative, depth + 1, base)
    }
  }
  fold(parsed.blocks, MAIN, 0, layout.frameBase)
  /* Each space's own text after the frame's, in the tree's order, under the space's name: what the build
     includes from each section's own folder (`\import`), so its own names resolve against that folder. */
  for (const section of layout.sections) {
    const path = seen.has(section.file) ? null : confine(root, section.file)
    let parsedSection: ParsedDocument | null = null
    try {
      if (path && statSync(path).size <= MAX_TEX_BYTES) {
        const bytes = readFileSync(path)
        parsedSection = parseLatex(bytes.toString('utf8'), section.file, macros, existsIn(section.base))
        hashes[section.file] = hashOf(bytes)
      }
    } catch {
      parsedSection = null
    }
    if (!parsedSection) continue
    seen.add(section.file)
    files.push(section.file)
    pulls[section.file] = { by: MAIN, with: 'import', as: section.base }
    if (section.heading) {
      blocks.push({
        kind: 'heading',
        id: `space:${section.base}`,
        srcStart: 0,
        srcEnd: 0,
        level: section.heading.level,
        segments: [{ text: section.heading.text, srcStart: 0, srcEnd: 0, literal: false, styles: [] }],
        numbered: true,
        file: section.file,
      })
    }
    fold(parsedSection.blocks, section.file, 1, section.base)
  }
  const builds: Record<string, string> = {}
  const others = othersOf(root, seen, hashes, builds, layout.folders)

  return { source, bytes: size, blocks, files, hashes, pulls, narrowsItself, others, builds }
}

/**
 * One paper, opened and parsed, with its chapters folded into reading order.
 *
 * ## Why `\include` is expanded here and not in the browser
 *
 * The page could be handed the main file and told to fetch each chapter. It is
 * not, for the reason every opinion in these apps is reached on this side: an
 * order assembled in two places is two orders, and this one disagreeing means a
 * reader is shown the argument's steps in the wrong sequence with nothing on
 * screen saying so. The document order is a fact about the source; it is
 * decided where the source is.
 *
 * Which files those are, and in what order, is `walk`'s to say — the one
 * walk of the includes, which `hashesOf` and `listPapers` make too.
 */
export function readPaper(epic: string, project: string | null): Paper | null {
  if (!isEpic(epic)) return null
  const at = paperAt(epic, project)
  if (!at) return null
  const root = at.dir
  const walked = walk(root, at.layout)
  if (!walked) return null
  const { source, blocks, files, hashes, pulls, narrowsItself, others, builds } = walked

  /*
   * Every `\ref` and every `\cite` in the paper, rewritten from its placeholder
   * into what the PDF prints.
   *
   * Here and nowhere else, and this is the one place it CAN be: the parser
   * emits `§ch:conclusion` and `[vanlehn2011relative]` because a single file
   * cannot know what chapter number a label in another file has, or what a key
   * means without the bibliography — see the essay on `Segment.note`. By this
   * line every chapter has been folded into reading order above, which is
   * exactly the knowledge a label index needs, and `root` is where the `.bib`
   * the preamble names can be opened. The same argument that expands
   * `\include` on this side rather than in the browser applies with more
   * force: a number assembled in two places is two numbers.
   *
   * The door gets the same rewriting for free. `read_paper` renders these
   * segments' text, so an agent reading the paper now reads "Chapter 6" and
   * "(VanLehn, 2011)" where it used to read markers — which is what the prose
   * says, and what a proposal about that prose has to quote.
   */
  const labels = buildLabelIndex(blocks)
  const bibliography = readBibliography(root, source, at.layout.frameBase)
  for (let i = 0; i < blocks.length; i++) {
    blocks[i] = mapSegments(blocks[i]!, (segment) => resolveCite(resolveRef(segment, labels), bibliography))
  }

  const outline = blocks
    .filter((b): b is PlacedBlock & { kind: 'heading' } => b.kind === 'heading')
    .map((b) => ({
      id: b.id,
      level: b.level,
      text: plainText(b.segments),
    }))

  /*
   * Every image the paper names, collected once here rather than recomputed.
   *
   * It is the `readSource` argument applied to pictures: `/api/figure` checks a
   * requested file against THIS list and not against the filesystem, so "show
   * the figures in this paper" cannot become "serve any file under this
   * directory". A `figures/` folder holding a private PDF the author never
   * included stays unreachable, because the paper never named it.
   */
  const figures: string[] = []
  for (const block of blocks) {
    if (block.kind !== 'figure') continue
    for (const graphic of block.graphics) if (!figures.includes(graphic)) figures.push(graphic)
  }

  return {
    epic,
    /* `root` and not the `dir` argument: `roots()` has already resolved it —
       and for the thesis root, realpath'd it — so this is the folder the fence
       in `confine` measures against rather than the string somebody typed into
       an environment variable. Two spellings of one folder would be two
       different `passage.path`s for one file, and every consumer compares that
       field for EQUALITY. */
    dir: root,
    title: braced(source, 'title'),
    author: braced(source, 'author'),
    blocks,
    outline,
    files,
    hashes,
    figures,
    pulls,
    narrowsItself,
    others,
    builds,
    clashes: clashesIn(source),
  }
}

/**
 * What every file of a paper IS right now, as hashes and nothing else.
 *
 * ## Why this exists beside `readPaper`, which already answers it
 *
 * `readPaper` hands out `hashes` and could be called for them. It also builds
 * the label index, opens the bibliography and resolves every reference, which
 * is the right price for a paper somebody is about to read and the wrong
 * price for a question asked every four seconds by every open page: "has
 * anything I am showing moved on disk?" So this stops after the walk.
 *
 * ## The same keys, by construction
 *
 * The page compares this answer against `Paper.hashes` file by file, so the
 * two have to agree about which files a paper has: a file present in one and
 * absent from the other would read as a change that never happened. They
 * agree because both are `walk`'s answer — this used to be a second spelling
 * of the same recursion, kept in step by a comment.
 *
 * `null` when there is no paper at all, which the page reads as "every file I
 * hold has gone" only after it has failed to fetch the paper again; it is not
 * an error and it is not a change to draw.
 */
export function hashesOf(epic: string, project: string | null): Record<string, string> | null {
  if (!isEpic(epic)) return null
  const at = paperAt(epic, project)
  if (!at) return null
  return walk(at.dir, at.layout)?.hashes ?? null
}

/** The files of `main.tex`'s own document, in the order it reaches them, with the hashes `hashesOf` answers. Null when there is no paper. */
export function shapeOf(epic: string, project: string | null): { files: string[]; hashes: Record<string, string> } | null {
  if (!isEpic(epic)) return null
  const at = paperAt(epic, project)
  const walked = at ? walk(at.dir, at.layout) : null
  return walked ? { files: walked.files, hashes: walked.hashes } : null
}

/**
 * The bibliography a paper names, opened and parsed.
 *
 * Only the files the preamble names — `\addbibresource{references.bib}` in
 * this thesis — and each one confined to the paper's root, so a preamble that
 * said `\addbibresource{../../.ssh/config}` would get no bibliography rather
 * than a parse of somebody's keys. That is the `figures` rule again: what the
 * paper names is what this reads, and a `.bib` merely lying beside `main.tex`
 * is not the paper's bibliography.
 *
 * A file that is named and not there is simply absent from `files`, and the
 * citations then say "no entry in" whatever WAS read — or, when nothing was,
 * that the paper names no bibliography. The two sentences are different faults
 * and are kept apart on purpose; see `Bibliography`.
 *
 * Read on every `readPaper`, like everything else here: no cache, so a key
 * added to the `.bib` a moment ago resolves on the next read. It is eighteen
 * kilobytes on the real thesis and the parse is linear.
 */
function readBibliography(root: string, source: string, base = ''): Bibliography {
  const files: string[] = []
  const entries = new Map(NO_BIBLIOGRAPHY.entries)
  for (const said of bibFilesNamed(source)) {
    /* Named from the frame's folder, which is where the build finds it. */
    const named = base ? posix.join(base, said) : said
    const path = confine(root, named)
    if (!path || !existsSync(path)) continue
    try {
      if (statSync(path).size > MAX_TEX_BYTES) continue
      /* First file wins for a key two files both define, which is what BibTeX
         does — it warns and keeps the first. Preferring the later one would
         silently hide the collision. */
      for (const [key, entry] of parseBib(readFileSync(path, 'utf8'))) if (!entries.has(key)) entries.set(key, entry)
      files.push(named)
    } catch {
      continue
    }
  }
  return files.length ? { entries, files } : NO_BIBLIOGRAPHY
}

/**
 * The image types this app will hand back, and the two it deliberately will not.
 *
 * The content type is looked up here rather than sniffed or guessed from the
 * bytes, because a guessed type is how a file that is not what it claims gets
 * executed as what it claims. A file whose extension is not in this table is
 * not served at all — the reading view keeps showing its filename in a box,
 * which is what it did for every figure before this door existed.
 *
 * SVG is absent on purpose and it is the interesting omission. An SVG is a
 * document, it can carry `<script>`, and this app serves it from
 * `127.0.0.1:7870` — the same origin as its own `/api`. A paper that included a
 * hostile SVG would get script execution against this module's origin, which is
 * precisely the origin `manifest.ts` argues so carefully for keeping.
 *
 * PDF is absent for a duller reason and one honest one. `<img>` cannot draw it,
 * so serving it would mean an `<object>` or an iframe — an embedded viewer on
 * this origin, which is the same hazard as the SVG with a bigger attack
 * surface. The thesis on this machine has one PDF figure and three PNGs; the
 * PDF keeps its filename box, and that is a visible, explicable gap rather than
 * a silent one.
 */
const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}

/** A bound on one image, for the reason `MAX_TEX_BYTES` exists. */
const MAX_IMAGE_BYTES = 16_000_000

export interface Figure {
  bytes: Uint8Array
  type: string
}

/**
 * One image, if the paper named it and this app is willing to draw it.
 *
 * Four checks, and each one is load-bearing:
 *
 *  1. `isEpic` on the slug, as everywhere.
 *  2. The file must appear in the paper's own `figures` list — see the comment
 *     there. This is the check that stops the door being a file server.
 *  3. The extension must be in `IMAGE_TYPES`, so the type sent is a constant in
 *     this file and never a function of the bytes.
 *  4. `confine` against the paper's own root, which is what catches a
 *     `\includegraphics{../../../.ssh/id_rsa.png}` and a symlink pointing out
 *     of the tree. Check 2 already makes that hard — the author would have to
 *     have written it into their own paper — but this is a typo threat model
 *     more than a hostile one, and the fence costs a line.
 */
export function readFigure(epic: string, file: string, project: string | null): Figure | null {
  const paper = readPaper(epic, project)
  if (!paper) return null
  if (!paper.figures.includes(file)) return null
  const dot = file.lastIndexOf('.')
  const type = dot === -1 ? undefined : IMAGE_TYPES[file.slice(dot).toLowerCase()]
  if (!type) return null
  const root = paperRoot(epic, project)
  if (!root) return null
  const path = confine(root, file)
  if (!path) return null
  try {
    if (statSync(path).size > MAX_IMAGE_BYTES) return null
    return { bytes: readFileSync(path), type }
  } catch {
    return null
  }
}

/**
 * The raw source of one file of one paper.
 *
 * Only reachable over the MCP door, and only for a file the paper itself named
 * — `readPaper` records them in `files` and this checks against that list
 * rather than against the filesystem. The difference matters: a check against
 * the filesystem would let an agent name any `.tex` under the epic's directory,
 * including a scratch file the author never included, and "what does the paper
 * say" would quietly become "what is lying around next to it".
 */
export function readSource(epic: string, file: string, project: string | null): string | null {
  const paper = readPaper(epic, project)
  if (!paper) return null
  if (!filesOf(paper).includes(file)) return null
  const root = paperRoot(epic, project)
  if (!root) return null
  const path = confine(root, file)
  if (!path) return null
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** The same file's bytes, as they are on the disk. */
export function sourceBytes(epic: string, file: string, project: string | null): Buffer | null {
  const root = paperRoot(epic, project)
  const path = root && Object.hasOwn(hashesOf(epic, project) ?? {}, file) ? confine(root, file) : null
  try {
    return path ? readFileSync(path) : null
  } catch {
    return null
  }
}

/** One replacement asked for: which file, which bytes, what goes there. */
export interface Edit {
  /** Relative to the paper's root, and it must be a file the paper names. */
  file: string
  /** Byte offsets into that file. `from === to` is an insertion. */
  from: number
  to: number
  /** What goes there. Empty is a deletion, which is an ordinary edit. */
  text: string
  /** What the caller believed that file was — `Paper.hashes[file]`. */
  was: string
}

export type Written =
  | { ok: true; bytes: number; hash: string }
  /**
   * A refusal, with `stale` set when the reason was that the file moved.
   *
   * The flag is not decoration: staleness is the one refusal the page must ACT
   * on rather than only report. Every other refusal here means "that edit was
   * not allowed" and the paper on screen is still right; stale means the paper
   * on screen is out of date, so the page has to re-read before it draws
   * anything else. One boolean is cheaper and steadier than parsing a sentence.
   */
  | { ok: false; why: string; stale: boolean }

/**
 * Replace one byte range in one file of one paper.
 *
 * ## The narrowest write that answers the question
 *
 * One file, one contiguous range, one replacement, and no way to name a second.
 * There is no create, no delete, no rename and no move. The reason is the one
 * `startPaper` gives for having no force flag: a door that cannot do a thing
 * does not have to be careful about when it does it, and the things ruled out
 * here are the ones with no undo.
 *
 * ## Concurrency, which is the part that can destroy work
 *
 * Nothing in this module is cached, on purpose, because a paper is being edited
 * WHILE this is running — the author may be in a real editor, an agent may be
 * rewriting a chapter, and a second container may be sending an edit of its
 * own. That is stated at the top of this file as a virtue of the READS, and it
 * is the whole hazard of the writes: every offset a caller holds was derived
 * from a version of the file, and applying it to a different version does not
 * fail. It succeeds, splicing text into the middle of a sentence somebody else
 * wrote, and the reader watching this app sees a paragraph that has gone subtly
 * wrong with nothing on screen saying why.
 *
 * So an edit carries `was`, the hash of the file as the caller last read it —
 * `Paper.hashes[file]`, handed out by `readPaper` — and this re-reads and
 * compares before it touches anything. A different hash means no write and a
 * sentence saying the file moved.
 *
 * The check is deliberately over the WHOLE FILE and not over the replaced
 * range. Range-local checking — "are the bytes I am about to replace still the
 * bytes I saw?" — is the guard the program this was extracted from had
 * (`expectedText`), it is cheaper, and it is not enough: an edit ABOVE the
 * range shifts everything below it, so the old offsets now name different text
 * which may happen to match the quote, and even when it does not, an edit whose
 * offsets are stale is an edit in the wrong place. The hash asks the only
 * question with a safe answer: is this the document those offsets were measured
 * against?
 *
 * The cost is stated rather than hidden: a paper being written in an editor
 * with autosave will refuse edits from this page until the page re-reads. That
 * is the correct trade, it costs one round trip to recover from, and the
 * alternative is a corruption nobody notices for a week.
 *
 * ## The ends have to be real places in a real file
 *
 * `from` and `to` are bytes and they arrive over the wire. They are checked to
 * be whole numbers, in order, inside the file, and on UTF-8 character
 * boundaries — see `onBoundary`. That last one is not paranoia: a cut through
 * the middle of an `ä` writes two half-characters into a file that had none,
 * and this codebase has already lost a bug to characters and bytes being
 * confused for one another (`inBytes`, in the parser).
 *
 * ## What may be written: text, and that is the whole rule now
 *
 * This used to refuse any replacement holding one of LaTeX's special
 * characters, and any range that covered one. That fence belonged to the view
 * this door served: prose drawn from the source, typed into in place, where a
 * `%` written back as itself comments out the rest of a line and the reader
 * could not see that it had. That view is gone. The page shows the `.tex`
 * itself and a suggestion is shown as a diff of the `.tex` itself, so what is
 * about to be written is exactly what the person is looking at — and a door
 * that refused `\cite{…}` would be refusing the edit an author most often
 * wants to accept. What is still refused is a NUL byte, which no `.tex` holds
 * and which is how a binary gets written through a text door.
 *
 * ## Written by rename, so a failure leaves the old file standing
 *
 * `writeFileSync` truncates and then writes, so a process killed between the
 * two leaves an empty or half-written thesis. The bytes go to a temporary file
 * beside the real one and are renamed over it, which is atomic within a
 * filesystem: either the whole new file is there or the whole old one is. The
 * mode is copied across, so a file somebody had made read-only for themselves
 * does not come back wearing this process's umask.
 *
 * ## Two writers, one way of writing
 *
 * `writeRange` splices a range — it is what accepting a suggestion does — and
 * `writeFile` replaces the whole text, which is what saving from the editor
 * does. They share `opened`, which is every check that is about the FILE, and
 * `put`, which is the rename. Neither can create, and neither can be aimed at a
 * file the paper does not name.
 */
export function writeRange(epic: string, edit: Edit, project: string | null): Written {
  const no = (why: string, stale = false): Written => ({ ok: false, why, stale })
  const file = opened(epic, edit.file, edit.was, project)
  if ('why' in file) return no(file.why, file.stale)
  const { path, bytes } = file

  const { from, to, text } = edit
  if (!Number.isInteger(from) || !Number.isInteger(to)) return no('That is not a byte range.')
  if (from < 0 || to < from || to > bytes.length) return no('That range is not inside the file.')
  if (!onBoundary(bytes, from) || !onBoundary(bytes, to)) {
    return no('That range cuts a character in half, so it does not name a place in this file.')
  }
  if (typeof text !== 'string') return no('There is nothing to write there.')
  if (text.includes('\0')) return no('That text holds a NUL byte, which a .tex file does not.')

  const replacement = Buffer.from(text, 'utf8')
  /* A no-op is refused rather than performed. Writing identical bytes moves the
     file's mtime, wakes every watcher on it, and invalidates the hash every
     other reader of this paper is holding, in order to change nothing. */
  if (bytes.subarray(from, to).equals(replacement)) return no('That edit changes nothing.')

  return put(path, Buffer.concat([bytes.subarray(0, from), replacement, bytes.subarray(to)]))
}

/**
 * Several ranges of one file, in ONE write: all of them or none.
 *
 * What accepting a group of suggestions is. Every range is checked against the
 * file as it is (the hash, the character boundaries, no two overlapping, no
 * NUL) before a single byte is spliced, and the result is renamed over the
 * file once, so there is no state of the file with part of a move applied.
 */
export function writeRanges(
  epic: string,
  edit: { file: string; was: string; edits: { from: number; to: number; text: string }[] },
  project: string | null,
): Written {
  const no = (why: string, stale = false): Written => ({ ok: false, why, stale })
  const file = opened(epic, edit.file, edit.was, project)
  if ('why' in file) return no(file.why, file.stale)
  const { path, bytes } = file
  if (!edit.edits.length) return no('There is nothing to write there.')
  const ordered = [...edit.edits].sort((a, b) => a.from - b.from || a.to - b.to)
  let last = -1
  let changed = false
  for (const one of ordered) {
    if (!Number.isInteger(one.from) || !Number.isInteger(one.to)) return no('That is not a byte range.')
    if (one.from < 0 || one.to < one.from || one.to > bytes.length) return no('That range is not inside the file.')
    if (!onBoundary(bytes, one.from) || !onBoundary(bytes, one.to)) {
      return no('That range cuts a character in half, so it does not name a place in this file.')
    }
    if (one.from < last) return no('Two of the changes cover the same words, so they cannot all apply.')
    last = one.to
    if (typeof one.text !== 'string' || one.text.includes('\0')) return no('That text holds a NUL byte, which a .tex file does not.')
    if (!bytes.subarray(one.from, one.to).equals(Buffer.from(one.text, 'utf8'))) changed = true
  }
  if (!changed) return no('That edit changes nothing.')
  const parts: Buffer[] = []
  let at = 0
  for (const one of ordered) {
    parts.push(bytes.subarray(at, one.from), Buffer.from(one.text, 'utf8'))
    at = one.to
  }
  parts.push(bytes.subarray(at))
  return put(path, Buffer.concat(parts))
}

/**
 * Replace the whole text of one file of one paper: what Save in the editor does.
 *
 * ## The whole file, guarded by what it was
 *
 * An editor holds a whole document, so it sends a whole document. The guard is
 * the same one a range has: `was`, the hash of the file as the editor last
 * read it. If the file on disk no longer hashes to that — the author saved from
 * another editor, an agent rewrote a paragraph, `git checkout` changed branch —
 * NOTHING is written and the answer says the file moved. A whole-file write is
 * the one that would otherwise lose the most: it does not splice into somebody
 * else's change, it erases it.
 *
 * What the page does with that refusal is its own business and it is a real
 * choice — take the disk's version, or keep what was typed — so this returns
 * `stale` and leaves the deciding to a person.
 *
 * ## An unchanged file is a success, not a refusal
 *
 * Saving text identical to what is on disk writes nothing and answers `ok`
 * with the hash it already had. `writeRange` refuses a no-op because a range
 * that changes nothing is a caller's mistake; a Save that changes nothing is a
 * person pressing ⌘S out of habit, and an error for that would be noise.
 */
export function writeFile(epic: string, edit: { file: string; text: string; was: string }, project: string | null): Written {
  const no = (why: string, stale = false): Written => ({ ok: false, why, stale })
  const file = opened(epic, edit.file, edit.was, project)
  if ('why' in file) return no(file.why, file.stale)
  if (typeof edit.text !== 'string') return no('There is nothing to write there.')
  if (edit.text.includes('\0')) return no('That text holds a NUL byte, which a .tex file does not.')
  const next = Buffer.from(edit.text, 'utf8')
  if (next.length > MAX_TEX_BYTES) return no('That is more than this program will write into one .tex file.')
  if (next.equals(file.bytes)) return { ok: true, bytes: next.length, hash: edit.was }
  return put(file.path, next)
}

/** The bytes of one file of the paper put back exactly, and only over the file it was taken to be (`was`): what cancelling an accepted change is. */
export function restoreFile(epic: string, file: string, bytes: Buffer, was: string, project: string | null): Written {
  const at = opened(epic, file, was, project)
  if ('why' in at) return { ok: false, why: at.why, stale: at.stale }
  return put(at.path, bytes)
}

/**
 * Every check that is about the file rather than about what is being put in it.
 *
 * The epic is a slug; the file is one the PAPER names, not merely one on disk;
 * it resolves inside the paper's root; it exists, is a file and is not
 * enormous; and it still hashes to what the caller says it read.
 */
function opened(
  epic: string,
  named: string,
  was: string,
  project: string | null,
): { path: string; bytes: Buffer } | { why: string; stale: boolean } {
  const no = (why: string, stale = false) => ({ why, stale })
  if (!isEpic(epic)) return no('That is not an epic name.')
  const paper = readPaper(epic, project)
  if (!paper) return no('There is no paper for that epic in this project.')
  /* The rule `readSource` applies, for the reason it gives: a check against the
     filesystem would let a caller name any `.tex` under the epic's directory,
     so "correct the paper" would quietly become "write to whatever is lying
     around beside it". A file the paper does not include is not the paper. */
  if (!filesOf(paper).includes(named)) {
    return no(`This paper does not name a file called “${named}”. It is made of: ${filesOf(paper).join(', ')}`)
  }
  const root = paperRoot(epic, project)
  if (!root) return no('There is no paper for that epic in this project.')
  const path = confine(root, named)
  if (!path) return no('That file is not inside this paper.')

  /* It never creates, and this is where that is enforced. `existsSync` alone
     would not be the check: a directory exists too, and `writeFileSync` onto
     one throws out of a request handler rather than answering. */
  let bytes: Buffer
  try {
    const found = statSync(path)
    if (!found.isFile()) return no('That is not a file.')
    if (found.size > MAX_TEX_BYTES) return no('That file is too large for this program to rewrite.')
    bytes = readFileSync(path)
  } catch {
    /* Undifferentiated, like every other refusal in this file: "it is not
       there", "it cannot be read" and "it is not a file" told apart is a way of
       asking this door what exists. */
    return no('That file could not be read.')
  }

  if (typeof was !== 'string' || was.length === 0) {
    return no('An edit has to say which version of the file it was measured against.', true)
  }
  if (hashOf(bytes) !== was) {
    return no(`${named} has changed on disk since this page read it. Nothing was written.`, true)
  }
  return { path, bytes }
}

/** The bytes, to a temporary beside the file and renamed over it. Whole new file or whole old one, never part of either. */
function put(path: string, next: Buffer): Written {
  /* Beside the file rather than under `/tmp`, because a rename is only atomic
     within one filesystem and a paper's folder may be on a different one. The
     name carries this process's pid and a random tail so that two writers
     cannot choose the same scratch file. */
  const scratch = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`
  try {
    writeFileSync(scratch, next, { mode: statSync(path).mode })
    renameSync(scratch, path)
  } catch (error) {
    /* The real file is untouched on either failure — that is what the temporary
       is for — so all that is left is not to litter. */
    try {
      rmSync(scratch, { force: true })
    } catch {
      /* Nothing to do and nothing to say: the edit has already failed, and a
         leftover `.tmp` is not the thing the person needs to hear about. */
    }
    return { ok: false, why: `That could not be written: ${(error as Error).message}`, stale: false }
  }
  return { ok: true, bytes: next.length, hash: hashOf(next) }
}
