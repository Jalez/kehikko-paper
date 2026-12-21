import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { ensureModuleDir, projectOnTree } from 'kehikot-module-protocol/serve'
import { ID } from './manifest.ts'
import { templateById, titleFor, type TemplateFile } from './templates.ts'
import { FRAME, SECTION, BACK, whereItWouldGo, MAIN } from './paper-layout.ts'
import { confine, real } from './paper-path.ts'
import { MAX_TEX_BYTES } from './paper-model.ts'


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
