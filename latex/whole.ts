import { diffBlocks, lines } from './hunks.ts'

/**
 * A whole file as somebody suggests it, cut into the places that differ from the file as it is.
 *
 * Pure, with no filesystem and no idea where a paper is kept: what it is handed is two texts, and
 * what it answers is quotes of the first. This is `propose_edit { text }` (#90): an agent sends the
 * file as it wants it, and Paper works out what differs, instead of the agent naming fragments. Every
 * word that would leave the file is in one of the places, so nothing can go unseen, and a revision
 * (the same call with other text) cannot lose what surrounds a change: what it does not change is
 * not in any place.
 *
 * Each place is a `find` that appears exactly once in the file, of whole lines, and the `replace`
 * those lines become. Places are grown by a line of context at a time, before and after in turn,
 * until their quote is unique (an insertion takes at least one line, since it has nothing of its
 * own to quote), and places whose quotes would touch are one place, so no two overlap.
 */

export interface Piece {
  find: string
  replace: string
}

/** A place, as line indices into each text: [oldA, oldB) and [newA, newB). */
interface Span {
  oldA: number
  oldB: number
  newA: number
  newB: number
}

const count = (source: string, find: string): number => {
  let seen = 0
  for (let at = source.indexOf(find); at !== -1 && seen < 2; at = source.indexOf(find, at + 1)) seen += 1
  return seen
}

/** The places where `text` differs from `source`, in order; none when they are the same. */
export function piecesOf(source: string, text: string): Piece[] {
  if (source === text) return []
  const a = lines(source)
  const b = lines(text)
  const n = a.keys.length
  const lineA = new Map(a.starts.map((at, i) => [at, i]))
  const lineB = new Map(b.starts.map((at, i) => [at, i]))
  let spans: Span[] = diffBlocks(source, text).map((block) => ({
    oldA: lineA.get(block.oldFrom)!,
    oldB: lineA.get(block.oldTo)!,
    newA: lineB.get(block.newFrom)!,
    newB: lineB.get(block.newTo)!,
  }))
  const quote = (s: Span) => source.slice(a.starts[s.oldA], a.starts[s.oldB])
  const wanted = (s: Span) => {
    const find = quote(s)
    return find.length === 0 || count(source, find) !== 1
  }
  /* Grow each until it is unique, merging what touches, until nothing moves. Context lines are the
     same in both texts (they lie outside every block), so a span grows on both sides alike. */
  for (let moved = true; moved; ) {
    moved = false
    const merged: Span[] = []
    for (const s of spans) {
      const last = merged.at(-1)
      if (last && last.oldB >= s.oldA) {
        last.oldB = Math.max(last.oldB, s.oldB)
        last.newB = Math.max(last.newB, s.newB)
        moved = true
      } else merged.push({ ...s })
    }
    spans = merged
    for (const [i, s] of spans.entries()) {
      if (!wanted(s)) continue
      const before = i > 0 ? spans[i - 1]!.oldB : 0
      const after = i < spans.length - 1 ? spans[i + 1]!.oldA : n
      /* Before first, then after; a span already at both ends of its room merges next round. */
      if (s.oldA > before && (s.oldB - s.oldA) % 2 === 0) {
        s.oldA--
        s.newA--
      } else if (s.oldB < after) {
        s.oldB++
        s.newB++
      } else if (s.oldA > before) {
        s.oldA--
        s.newA--
      } else if (i > 0) {
        s.oldA--
        s.newA--
      } else if (i < spans.length - 1) {
        s.oldB++
        s.newB++
      } else break
      moved = true
    }
  }
  return spans.map((s) => ({ find: quote(s), replace: text.slice(b.starts[s.newA], b.starts[s.newB]) }))
}
