import { changesBetween, type Segment, type Where } from '../../latex/changes.ts'

/**
 * How a change is drawn, wherever it is: in the source, where the passage stands
 * (`source-editor.tsx`), and in the list of all of them (`changes-list.tsx`).
 *
 * One spelling of it, so that the two cannot come to show a person two different
 * changes: what is compared with what, in which order old and new are put, what
 * is said of each besides its colour, and how words that are nothing but space
 * are made something to see. The source lays the pieces over a document that
 * holds one of the two texts; the list has no document and draws them all.
 */

export type Side = 'staged' | 'disk'

/**
 * What differs. `here` is what the file holds at the place and `other` what
 * stands against it: what a suggestion would put there, or what the baseline had.
 */
export function segmentsOf(side: Side, here: string, other: string, where: Where): readonly Segment[] {
  return side === 'staged' ? changesBetween(here, other, where) : changesBetween(other, here, where)
}

export interface Piece {
  /** The same on both sides, what leaves, or what comes. */
  how: 'same' | 'gone' | 'come'
  text: string
  /** Whether the file holds it. */
  held: boolean
  /** The half of a pair the file does not hold: old and new are still two things to read. */
  beside: boolean
}

/** The pieces in the order they are read: what is the same, and of what is not the old before the new. */
export function piecesOf(side: Side, segments: readonly Segment[]): Piece[] {
  const out: Piece[] = []
  const staged = side === 'staged'
  for (const part of segments) {
    if (part.same) out.push({ how: 'same', text: staged ? part.old : part.new, held: true, beside: false })
    else {
      const pair = part.old !== '' && part.new !== ''
      if (part.old) out.push({ how: 'gone', text: part.old, held: staged, beside: pair && !staged })
      if (part.new) out.push({ how: 'come', text: part.new, held: !staged, beside: pair && staged })
    }
  }
  return out
}

/** `del` and `ins`, so that it is not the colour alone that says which, to an eye or to a screen reader. */
export const DRAWN = {
  gone: { tag: 'del', says: 'removed' },
  come: { tag: 'ins', says: 'added' },
} as const

export const diffClass = (how: 'gone' | 'come', beside = false, current = false): string =>
  `cm-diff-${how}${current ? ' cm-sugg-current' : ''}${beside ? ' cm-diff-beside' : ''}`

/** Words that are nothing but space, as something to see. */
export const unseen = (text: string): string => (text.trim() ? '' : text.replace(/\n[^\S\n]*\n\s*/g, '¶').replace(/\n/g, '↵').replace(/\s/g, '␣'))
