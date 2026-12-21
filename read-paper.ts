import { existsSync, readFileSync, statSync } from 'node:fs'
import { posix } from 'node:path'
import { NO_BIBLIOGRAPHY, bibFilesNamed, parseBib, resolveCite, type Bibliography } from './latex/bib.ts'
import { buildLabelIndex, mapSegments, resolveRef } from './latex/labels.ts'
import { plainText } from './latex/parse.ts'
import { roots, paperAt } from './paper-layout.ts'
import { isEpic, confine } from './paper-path.ts'
import { MAX_TEX_BYTES, type PaperBrief, type PlacedBlock, type Paper, clashesIn } from './paper-model.ts'
import { braced, walk } from './paper-walk.ts'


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
