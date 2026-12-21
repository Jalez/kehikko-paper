import { hunksOf } from '../latex/hunks.ts'

/** A stretch of a file's text that the disk replaced. `n` counts them, so the same range twice is still news. */
export interface Changed {
  file: string
  from: number
  to: number
  /** Every stretch that changed, the first included, in order: each is marked where it is printed, and nothing between them. */
  parts?: { from: number; to: number }[]
  n: number
}

/**
 * Where two texts first differ, as a range of the NEW one.
 *
 * ONE change, the first, and not the stretch from the first to the last: an
 * agent that edited a heading and a sentence three pages below it did not
 * change everything between them, and a mark on the PDF drawn over all of it
 * points at text nobody touched. The first change is where a person is taken;
 * the rest are walked to one at a time. Words, not lines: a changed word in a
 * long line is that word. Empty (`from === to`) when something was only taken
 * out there.
 */
export function changedBy(file: string, old: string, next: string, was: Changed | null): Changed | null {
  if (old === next) return was
  const all = hunksOf(old, next)
  const first = all[0]
  if (!first) return was
  return {
    file,
    from: first.newFrom,
    to: first.newTo,
    ...(all.length > 1 ? { parts: all.map((one) => ({ from: one.newFrom, to: one.newTo })) } : {}),
    n: (was?.n ?? 0) + 1,
  }
}
