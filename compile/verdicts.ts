import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Whether one exact text of a paper compiles, remembered.
 *
 * Two things find that out: the person's own compile (`build.ts`) and the check
 * of a suggestion in a scratch copy (`check.ts`). Both name what they compiled
 * the same way (`inputsKey`), so that what one found is free to the other: a
 * suggestion that was checked and then accepted is not compiled twice to learn
 * whether the paper compiles now, and the text a suggestion is measured against
 * is usually the text the PDF on screen was made of.
 *
 * In memory, bounded, and derived: losing it costs a compile.
 */

export interface Verdict {
  /** Null: it was tried, and whether it compiles could not be told (`why`). */
  ok: boolean | null
  /** The first error the engine named, in one line. Null when there was none. */
  error: string | null
  /** Why it could not be told, in words that finish "Not checked: …". */
  why: string | null
  ms: number
  /** Files the engine did not find. Once one of them is there, a "no" is asked again. */
  missing?: readonly string[]
}

const MAX_KEPT = 600
/** How long “it could not be told” is the answer: a network that was away comes back. */
const UNTOLD_MS = 10 * 60_000
const kept = new Map<string, { verdict: Verdict; at: number }>()

export function remember(key: string, verdict: Verdict): void {
  kept.delete(key)
  kept.set(key, { verdict, at: Date.now() })
  while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!)
}

export function known(key: string, now = Date.now()): Verdict | null {
  const had = kept.get(key)
  if (!had) return null
  const found = had.verdict
  if (found.ok === null && now - had.at > UNTOLD_MS) return null
  if (found.ok === false && found.missing?.some((path) => existsSync(path))) {
    kept.delete(key)
    return null
  }
  return found
}

/** For tests: forget every verdict. */
export function forgetVerdicts(): void {
  kept.clear()
}

/** How many files a paper's folder may hold before it is not fingerprinted: such a folder is not checked. */
export const MAX_INPUT_FILES = 4000
const MAX_INPUT_DEPTH = 8
const MAX_TEXT_BYTES = 4_000_000

/** What is in a paper's folder: every `.tex` by the hash of its bytes, and everything else — figures, bibliographies, classes — by name, size and time. */
export interface Inputs {
  texts: Record<string, string>
  beside: string
}

/* A text's hash, by what the file system says of it: reading a list again reads no file again. */
const hashed = new Map<string, { of: string; hash: string }>()

function hashAt(path: string, of: string): string {
  const had = hashed.get(path)
  if (had?.of === of) return had.hash
  const hash = createHash('sha256').update(readFileSync(path)).digest('hex')
  hashed.set(path, { of, hash })
  if (hashed.size > 2000) hashed.delete(hashed.keys().next().value!)
  return hash
}

/**
 * Every `.tex` in the folder and not only the paper's own files: which files
 * the paper is made of is read off the texts, and a text that does not compile
 * may be one they cannot be read off any more. Null when there is more in the
 * folder than this looks through. What a paper draws from elsewhere in its
 * project is not in it.
 */
export function inputsOf(root: string): Inputs | null {
  const texts: Record<string, string> = {}
  const beside = createHash('sha256')
  let count = 0
  const look = (dir: string, at: string, depth: number): boolean => {
    let names: string[]
    try {
      names = readdirSync(dir).sort()
    } catch {
      return true
    }
    for (const name of names) {
      /* Dot-entries are a repository's; and a save's own scratch file is beside the text for a moment. */
      if (name.startsWith('.') || /\.\d+\.[a-z0-9]+\.tmp$/.test(name)) continue
      const file = at ? `${at}/${name}` : name
      const path = join(dir, name)
      try {
        const found = statSync(path)
        if (found.isDirectory()) {
          if (depth >= MAX_INPUT_DEPTH || !look(path, file, depth + 1)) return false
          continue
        }
        if (++count > MAX_INPUT_FILES) return false
        const of = `${found.size}:${found.mtimeMs}:${found.ino}`
        if (name.endsWith('.tex') && found.size <= MAX_TEXT_BYTES) texts[file] = hashAt(path, of)
        else beside.update(`${file}\0${found.size}\0${found.mtimeMs}\n`)
      } catch {
        continue
      }
    }
    return true
  }
  return look(root, '', 0) ? { texts, beside: beside.digest('hex') } : null
}

/** The name of one exact text of a paper, with everything beside it and the engines there are to compile it with. */
export function inputsKey(inputs: Inputs, engines: readonly { name: string; path: string }[]): string {
  return createHash('sha256')
    .update(JSON.stringify([Object.entries(inputs.texts).sort(([a], [b]) => (a < b ? -1 : 1)), inputs.beside, engines.map((one) => one.path)]))
    .digest('hex')
}
