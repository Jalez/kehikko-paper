import { surroundings, wordsIn, type Where } from '../latex/changes.ts'
import type { Proposal } from '../latex/propose.ts'
import type { Piece, Side } from './editor/drawn.ts'
import { indexAt, type Eol } from './lib/offsets.ts'
import { placement } from './suggestions.ts'

/**
 * Every change waiting on a paper, as the list of them shows it (2.26.0, #90).
 *
 * Nothing is kept here and nothing is decided here: it is the server's one list
 * of proposals, put in the order it is read and said in words. Pure, so that
 * what is listed, counted and grouped is tests and not paragraphs.
 *
 * ## Every one of them, once
 *
 * The walk (`stopsOf`) leaves out what has no place in the text: a suggestion
 * whose words are gone, a file that was deleted. And the source draws one of
 * several versions of a passage. Here each proposal is a row, exactly once.
 *
 * ## What goes together
 *
 * - A `Change` is what one Accept takes: a suggestion, or a whole group.
 * - A `Card` is what one answer can touch: changes whose words overlap (the
 *   server's `alt`) are versions, and the group a version is in is answered with
 *   it. Cards are never split, by a filter neither.
 */
export interface Change {
  key: string
  /** In the order they are in the file. */
  members: Proposal[]
  kind: Filter
}

export interface Card {
  key: string
  changes: Change[]
}

/** Which of them are shown: all, suggested, changed in the files, out of date. */
export type Filter = 'staged' | 'disk' | 'stale'
export const FILTERS: readonly Filter[] = ['staged', 'disk', 'stale']

const isStaged = (p: Proposal) => (p.kind ?? 'staged') === 'staged'

const kindOf = (members: readonly Proposal[]): Filter => (members.some((m) => m.held) ? 'stale' : members.some((m) => !isStaged(m)) ? 'disk' : 'staged')

/**
 * The cards in reading order: the files as `order` has them (what it does not
 * name after them, by name), then the place in the file; what has no place in
 * the text after what has one.
 */
export function cardsOf(proposals: readonly Proposal[], order: readonly string[]): Card[] {
  const others = [...new Set(proposals.map((p) => p.file))].filter((file) => !order.includes(file)).sort()
  const rank = new Map([...order, ...others].map((file, i) => [file, i]))
  const before = (a: Proposal, b: Proposal) =>
    rank.get(a.file)! - rank.get(b.file)! || Number(a.held === 'gone') - Number(b.held === 'gone') || a.from - b.from || a.at - b.at || (a.id < b.id ? -1 : 1)

  /* Which changes a tie (a group, an overlap) puts in one card. */
  const parent = new Map<string, string>()
  const root = (key: string): string => {
    let at = key
    while ((parent.get(at) ?? at) !== at) at = parent.get(at)!
    return at
  }
  const changeKey = (p: Proposal) => (p.group ? `g:${p.group}` : `p:${p.id}`)
  for (const p of proposals) {
    if (!p.alt) continue
    const a = root(changeKey(p))
    const b = root(`a:${p.alt}`)
    if (a !== b) parent.set(a, b)
  }

  const changes = new Map<string, Proposal[]>()
  for (const p of proposals) changes.set(changeKey(p), [...(changes.get(changeKey(p)) ?? []), p])
  const cards = new Map<string, Change[]>()
  for (const [key, members] of changes) {
    const at = root(key)
    cards.set(at, [...(cards.get(at) ?? []), { key, members: members.sort(before), kind: kindOf(members) }])
  }
  const first = (one: Change) => one.members[0]!
  const filed = (one: Change) => Math.min(...one.members.map((m) => m.at))
  return [...cards.values()]
    .map((list): Card => {
      /* Versions: what is in the file first, then the suggestions in the order they came. As in the source. */
      const sorted = list.sort((a, b) => Number(isStaged(first(a))) - Number(isStaged(first(b))) || filed(a) - filed(b) || before(first(a), first(b)))
      return { key: sorted[0]!.key, changes: sorted }
    })
    .sort((a, b) => before(earliest(a, before), earliest(b, before)))
}

const earliest = (card: Card, before: (a: Proposal, b: Proposal) => number): Proposal => card.changes.map((one) => one.members[0]!).reduce((a, b) => (before(b, a) < 0 ? b : a))

/** The cards a filter leaves. A card is shown whole, or not. */
export const filtered = (cards: readonly Card[], filter: Filter | null): Card[] => (filter === null ? [...cards] : cards.filter((card) => card.changes.some((one) => one.kind === filter)))

/** Every row of these cards, in the order they are drawn. */
export const rowsOf = (cards: readonly Card[]): Proposal[] => cards.flatMap((card) => card.changes.flatMap((one) => one.members))

export interface Counts {
  changes: number
  places: number
  by: Record<Filter, number>
}

export function countsOf(cards: readonly Card[]): Counts {
  const all = cards.flatMap((card) => card.changes)
  const by: Record<Filter, number> = { staged: 0, disk: 0, stale: 0 }
  for (const one of all) by[one.kind] += 1
  return { changes: all.length, places: all.reduce((n, one) => n + one.members.length, 0), by }
}

const several = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** "12 changes in 17 places", and "12 changes" where each is in one place. */
export const countsSaid = (counts: Counts): string => several(counts.changes, 'change', 'changes') + (counts.places > counts.changes ? ` in ${several(counts.places, 'place', 'places')}` : '')

/** What Decline at `p` takes with it: its group, the versions of its passage, and the groups those are in. As the door answers it. */
export function declinedWith(proposals: readonly Proposal[], p: Proposal): Proposal[] {
  const own = proposals.filter((one) => one.id === p.id || (p.group !== undefined && one.group === p.group))
  const mates = p.alt ? proposals.filter((one) => one.alt === p.alt) : []
  const groups = new Set(mates.map((one) => one.group).filter(Boolean))
  return proposals.filter((one) => own.includes(one) || mates.includes(one) || (one.group !== undefined && groups.has(one.group)))
}

/** Why one is out of date, in words. Null when it is not. */
export function outOfDateSaid(p: Proposal): string | null {
  if (!p.held) return null
  if (p.held === 'ambiguous') return 'Out of date: the text it quotes is now in the file more than once, so which place it is about is not known.'
  if (p.held === 'changed') return 'Out of date: the text it quotes was changed since it was suggested.'
  return p.asked ? 'Out of date: the text it quotes is not in the file any more.' : 'Out of date: it was kept without the passage it quotes, so it cannot be found in the file again.'
}

/** Why Accept is held back at this change, in words; null when it is not. */
export function heldBackSaid(change: Change): string | null {
  const held = change.members.filter((m) => m.held)
  if (!held.length) return null
  if (change.members.length === 1) return 'It cannot be accepted, because applying it would be a guess. Decline it, or ask for it to be suggested again.'
  return `None of its ${change.members.length} places can be accepted: ${held.length === 1 ? 'one is' : `${held.length} are`} out of date, and they are answered together.`
}

/** A text of the paper as the page holds it, with what its offsets are asked through. */
export interface Text {
  text: string
  eol: Eol
  lines: readonly number[]
  where(at: number): Where
}

/** Where each line of a text starts. */
function linesOf(text: string): number[] {
  const out = [0]
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) out.push(at + 1)
  return out
}

/** The one-based line of a place. */
export function lineIn(lines: readonly number[], at: number): number {
  let lo = 0
  let hi = lines.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (lines[mid]! <= at) lo = mid
    else hi = mid - 1
  }
  return lo + 1
}

/** What `rowOf` asks of a text, worked out once for it. */
export function textOf(text: string, eol: Eol): Text {
  let where: ReturnType<typeof surroundings> | null = null
  return { text, eol, lines: linesOf(text), where: (at) => (where ??= surroundings(text))(at) }
}

export interface Row {
  p: Proposal
  side: Side
  /** What the file holds at the place, and what stands against it (`segmentsOf`). */
  here: string
  other: string
  where: Where
  /** The line it is on, when it has a place in the text on screen. */
  line: number | null
  /** The text it stands in, for a person who does not know the place by heart. */
  lead: string
  tail: string
}

const flat = (s: string) => s.replace(/\r\n/g, '\n')

/** How much of the text before and after is shown: the line it is on and one more, and never more than this. */
const AROUND = 140

function around(text: Text, from: number, to: number): { lead: string; tail: string } {
  const line = lineIn(text.lines, from)
  const end = lineIn(text.lines, to)
  const start = Math.max(text.lines[Math.max(0, line - 2)]!, from - AROUND)
  const stop = Math.min(text.lines[end + 1] !== undefined ? text.lines[end + 1]! - 1 : text.text.length, to + AROUND)
  const cut = (at: number) => at > 0 && /[\udc00-\udfff]/.test(text.text[at] ?? '') && /[\ud800-\udbff]/.test(text.text[at - 1]!)
  const a = cut(start) ? start + 1 : start
  const b = cut(stop) ? stop - 1 : stop
  return {
    lead: from > a ? `${a === from - AROUND || a === from - AROUND + 1 ? '…' : ''}${text.text.slice(a, from)}`.replace(/^\s+/, '') : '',
    tail: b > to ? `${text.text.slice(to, b)}${b === to + AROUND || b === to + AROUND - 1 ? '…' : ''}`.trimEnd() : '',
  }
}

/**
 * What one row draws. From the text on the screen when the change has its place
 * there — the very passage the source draws it on — and otherwise from what was
 * kept with it: the passage as it was quoted, and as it would read.
 */
export function rowOf(p: Proposal, text: Text | null): Row {
  const side: Side = isStaged(p) ? 'staged' : 'disk'
  /* A new file is all of it new. */
  if (text && p.kind === 'new') return { p, side, here: text.text, other: '', where: {}, line: null, lead: '', tail: '' }
  const at = text && !p.held && (isStaged(p) || p.kind === 'disk') ? placement(p, text.text, text.eol) : null
  if (text && at) {
    return { p, side, here: text.text.slice(at.from, at.to), other: at.replacement, where: text.where(at.from), line: lineIn(text.lines, at.from), ...around(text, at.from, at.to) }
  }
  const placed = text !== null && (p.held === 'changed' || p.held === 'ambiguous')
  return {
    p,
    side,
    here: flat(side === 'staged' ? (p.asked?.find ?? p.was_text) : p.was_text),
    other: flat(side === 'staged' ? (p.asked?.replace ?? p.text) : p.text),
    where: {},
    line: placed ? lineIn(text.lines, indexAt(text.text, p.from, text.eol)) : null,
    lead: '',
    tail: '',
  }
}

/** How much leaves and how much comes, in words. */
export function sizeSaid(pieces: readonly Piece[]): string {
  const of = (how: 'gone' | 'come') => pieces.filter((one) => one.how === how)
  const words = (how: 'gone' | 'come') => of(how).reduce((n, one) => n + wordsIn(one.text), 0)
  const gone = words('gone')
  const come = words('come')
  if (!of('gone').length && !of('come').length) return pieces.length ? 'Only where the lines are broken changes' : ''
  const count = (n: number) => several(n, 'word', 'words')
  if (!of('come').length) return gone ? `Removes only: ${count(gone)}` : 'Removes only'
  if (!of('gone').length) return come ? `Adds only: ${count(come)}` : 'Adds only'
  return gone || come ? `Removed ${count(gone)}, added ${come}` : 'Only signs or spaces change'
}

/** A run this long that leaves one place and comes in another is said to have moved. Said and nothing else. */
const MOVED = 40
/** More text than this in one change is not looked through. */
const MOST_LOOKED = 200_000

/**
 * Which rows of one change text moves from, and to. Answers for each row 'from',
 * 'to' or both, by its index.
 */
export function movedIn(rows: readonly (readonly Piece[])[]): Map<number, 'from' | 'to' | 'both'> {
  const out = new Map<number, 'from' | 'to' | 'both'>()
  if (rows.length < 2) return out
  const texts = (how: 'gone' | 'come') => rows.map((pieces) => pieces.filter((one) => one.how === how && one.text.length >= MOVED).map((one) => one.text))
  const gone = texts('gone')
  const come = texts('come')
  if ([...gone, ...come].flat().reduce((n, text) => n + text.length, 0) > MOST_LOOKED) return out
  const runs = new Map<string, Set<number>>()
  gone.forEach((list, row) => {
    for (const text of list) {
      for (let at = 0; at + MOVED <= text.length; at++) {
        const run = text.slice(at, at + MOVED)
        if (!run.trim()) continue
        runs.set(run, (runs.get(run) ?? new Set()).add(row))
      }
    }
  })
  const mark = (row: number, way: 'from' | 'to') => out.set(row, out.has(row) && out.get(row) !== way ? 'both' : way)
  come.forEach((list, row) => {
    for (const text of list) {
      for (let at = 0; at + MOVED <= text.length; at++) {
        for (const other of runs.get(text.slice(at, at + MOVED)) ?? []) {
          if (other === row) continue
          mark(other, 'from')
          mark(row, 'to')
        }
      }
    }
  })
  return out
}

/** The row to go to when `at` is not listed any more: the next that still is, else the one before. */
export function nextRow(was: readonly string[], now: readonly string[], at: string): string | null {
  const left = new Set(now)
  if (left.has(at)) return at
  const from = was.indexOf(at)
  if (from === -1) return now[0] ?? null
  return was.slice(from + 1).find((id) => left.has(id)) ?? was.slice(0, from).findLast((id) => left.has(id)) ?? now[0] ?? null
}
