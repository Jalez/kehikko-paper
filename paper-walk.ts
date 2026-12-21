import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, posix } from 'node:path'
import { findMacros, parseLatex, type Block, type Macro, type ParsedDocument } from './latex/parse.ts'
import { type Layout, ONE_FOLDER } from './paper-layout.ts'
import { confine } from './paper-path.ts'
import { MAX_TEX_BYTES, MAX_INCLUDE_DEPTH, type PlacedBlock, type Pull, hashOf } from './paper-model.ts'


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
export function braced(source: string, command: string): string | null {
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
export function walk(root: string, layout: Layout = ONE_FOLDER): Walked | null {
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

  const macros: ReadonlyMap<string, Macro> = findMacros(source)
  const { fold, existsIn, blocks, files, seen, pulls, narrowed } = includeReader(root, layout, hashes, macros)
  const parsed = parseLatex(source, MAIN, macros, existsIn(layout.frameBase))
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

  return { source, bytes: size, blocks, files, hashes, pulls, narrowsItself: narrowed(), others, builds }
}

function includeReader(root: string, layout: Layout, hashes: Record<string, string>, macros: ReadonlyMap<string, Macro>) {
  const MAIN = layout.frame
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
  return { fold, existsIn, blocks, files, seen, pulls, narrowed: () => narrowsItself }
}
