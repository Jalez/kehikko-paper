import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { KEHIKOT_DIR, flatten, kehikotDir, moduleDir, moduleFolder, rollUp, rooted, spaceOfKehikotPath, type SubtreeNode } from 'kehikot-module-protocol'
import { projectOnTree } from 'kehikot-module-protocol/serve'
import { ID } from './manifest.ts'
import { PROJECT_PAPER, filesOfSpace } from './src/lib/tree-paper.ts'
import { treeOf } from './tree.ts'
import { isEpic, confine } from './paper-path.ts'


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
export const ONE_FOLDER: Layout = { frame: 'main.tex', frameBase: '', sections: [], folders: [''] }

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
