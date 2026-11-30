import { readFileSync } from 'node:fs'

import { onProjectLeft } from './stale.ts'
import { verdictOf } from './compile/check.ts'
import { afterWrite, ctxOf, markCancelled, reviewOf } from './review.ts'
import { noteUndone } from './proposals.ts'
import { MAIN, confine, hashOf, paperRoot, readSource, restoreFile } from './store.ts'

/**
 * The suggestions accepted lately, kept so that the last can be taken back
 * exactly: the bytes of each file it changed, as they were.
 *
 * It is for one moment: an accept after which the paper does not compile, with
 * the way back offered right there (#90). What `review.ts` keeps about accepted
 * changes is for the days after, finds a change again by the words around it,
 * and keeps a bounded piece of it; this puts the file back byte for byte, and
 * only over the very file the accept left. Once the file is another one it is
 * refused: `review.ts`'s list is then the way.
 *
 * In memory, and bounded: a restart forgets it.
 */

interface Took {
  n: number
  /** Several accepted with one press are taken back with one. */
  batch: string | null
  ids: string[]
  /** Each file it changed: what it held before, and what it has been since. */
  files: Map<string, { before: Buffer; after: string }>
  /** The paper's text before and after, as `textKey` names it. Null where it cannot be checked. */
  from: string | null
  to: string | null
}

const MAX_KEPT = 12
const MAX_BYTES = 24_000_000
const kept = new Map<string, Took[]>()
let next = 1

const keyOf = (project: string, epic: string): string => `${project}\0${epic}`

onProjectLeft((project) => {
  for (const key of [...kept.keys()]) if (key.startsWith(`${project}\0`)) kept.delete(key)
})

/** A suggestion was accepted: `before` is the file as it was, `after` the hash of it now, `from` and `to` what the paper's texts are called. */
export function noteAccept(
  project: string,
  epic: string,
  one: { ids: string[]; file: string; before: Buffer; after: string; batch: string | null; from: string | null; to: string | null },
): void {
  const at = keyOf(project, epic)
  const list = kept.get(at) ?? []
  const last = list.at(-1)
  if (last && one.batch !== null && last.batch === one.batch) {
    last.ids.push(...one.ids)
    last.files.set(one.file, { before: last.files.get(one.file)?.before ?? one.before, after: one.after })
    last.to = one.to
    last.n = next++
  } else {
    list.push({ n: next++, batch: one.batch, ids: [...one.ids], files: new Map([[one.file, { before: one.before, after: one.after }]]), from: one.from, to: one.to })
  }
  const size = () => list.reduce((sum, took) => sum + [...took.files.values()].reduce((n, f) => n + f.before.length, 0), 0)
  while (list.length > MAX_KEPT || (list.length > 1 && size() > MAX_BYTES)) list.shift()
  kept.set(at, list)
}

/** The last one, while every file it changed is still as it left it. */
function last(project: string, epic: string, root: string): Took | null {
  const took = kept.get(keyOf(project, epic))?.at(-1)
  return took && moved(took, root) === null ? took : null
}

/** A file this accept changed that is not as it left it any more, or null. Off the disk: the paper may not name a chapter while main.tex is broken. */
function moved(took: Took, root: string): string | null {
  for (const [file, one] of took.files) {
    const path = confine(root, file)
    try {
      if (!path || hashOf(readFileSync(path)) !== one.after) return file
    } catch {
      return file
    }
  }
  return null
}

/** The last accept, when the paper compiled before the latest accepts and does not now. Offered back where that is said. */
export interface Broke {
  n: number
  /** How many changes it put in the paper. */
  count: number
  files: string[]
  /** The first error, in one line. */
  error: string
  /** Others were accepted since it last compiled: taking this one back may not be enough. */
  more: boolean
}

/** @param named what the paper's text as it is now is called (`textKey`): asked only when there is something to offer */
export function brokeOf(project: string, epic: string, named: () => string | null): Broke | null {
  if (!kept.get(keyOf(project, epic))?.length) return null
  const root = paperRoot(epic, project)
  const took = root ? last(project, epic, root) : null
  const text = took ? named() : null
  if (!root || !took || text === null) return null
  const now = verdictOf(root, text)
  if (now?.ok !== false) return null
  /* Something else was written since (another file): then the accept's own result has to be what does not compile. */
  if (took.to !== text && (took.to === null || verdictOf(root, took.to)?.ok !== false)) return null
  /* It compiled before this one; or before an earlier one, with nothing but accepts between. */
  const list = kept.get(keyOf(project, epic))!
  let from = list.length - 1
  for (let i = from; i >= 0; i--) {
    const before = list[i]!.from === null ? null : verdictOf(root, list[i]!.from!)
    if (before?.ok) return { n: took.n, count: took.ids.length, files: [...took.files.keys()], error: now.error ?? 'The engine named no error.', more: i < from }
    if (i > 0 && list[i - 1]!.to !== list[i]!.from) return null
  }
  return null
}

/**
 * Texts that have to be known for `brokeOf` to say anything: the paper as the
 * last accept left it, and as it was before. Only while the paper is still that
 * text; ahead of the suggestions waiting.
 */
export function toKnow(project: string, epic: string, at: { root: string; base: string }): { key: string; changed: Map<string, Buffer> }[] {
  const took = kept.get(keyOf(project, epic))?.at(-1)
  if (!took || took.to !== at.base) return []
  const after = verdictOf(at.root, at.base)
  if (!after) return [{ key: at.base, changed: new Map() }]
  if (after.ok !== false || took.from === null || verdictOf(at.root, took.from)) return []
  return [{ key: took.from, changed: new Map([...took.files].map(([file, one]) => [file, one.before])) }]
}

/** Put back exactly what the last accept changed. Refused when a file it changed has moved on. */
export function undoAccept(project: string, epic: string, n: number): { ok: true; count: number } | { ok: false; why: string } {
  const list = kept.get(keyOf(project, epic)) ?? []
  const took = list.at(-1)
  if (!took || took.n !== n) return { ok: false, why: 'That is no longer the last accepted change, so nothing was put back.' }
  const ctx = ctxOf(project, epic)
  if (!ctx) return { ok: false, why: 'There is no paper for that epic in this project.' }
  const held = reviewOf(ctx).readOnly
  if (held) return { ok: false, why: held }
  const file = moved(took, ctx.dir)
  if (file !== null) {
    return { ok: false, why: `${file} has changed since that was accepted, so nothing was put back: it would have taken the later changes with it. “Cancel the last accepted change” in the Run menu can still look for its words.` }
  }
  let count = 0
  /* main.tex first: while it is broken the paper may not name the others. */
  for (const [file, one] of [...took.files].sort(([a], [b]) => Number(b === MAIN) - Number(a === MAIN))) {
    const now = readSource(epic, file, project)
    const written = restoreFile(epic, file, one.before, one.after, project)
    if (!written.ok || now === null) {
      return { ok: false, why: `${written.ok ? `${file} could not be read.` : written.why}${count ? ' Part of it was put back.' : ''}` }
    }
    /* The baseline had taken the accepted words in, and gives them back with the file: nothing is left to review. */
    const there = ctxOf(project, epic)
    if (there) afterWrite(there, file, now, one.before.toString('utf8'))
    count += 1
  }
  list.pop()
  markCancelled(project, epic, took.ids)
  noteUndone(project, epic, took.ids)
  return { ok: true, count: took.ids.length }
}
