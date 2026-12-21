/**
 * What differs between a passage as it is and the passage as it would read, as
 * the places a person looks at: what leaves and what comes, and the rest of the
 * passage as it stands.
 *
 * ## Never wrong, sometimes coarse
 *
 * The answer is the whole of both texts, cut into segments: the olds one after
 * the other are the passage as it is and the news are the passage as it would
 * read, byte for byte. Whatever is decided below about tokens, tables and how
 * much to compare only moves the cuts. What is in no `change` is the same on
 * both sides, or differs only in where its lines are broken (`rewrapped`).
 *
 * ## Units
 *
 * Words in any alphabet (`päivä` is one), numbers, control sequences, a citation
 * or a reference with its keys, a formula, `\verb`. A change inside one shows the
 * whole of it, old and new: half a command is not a thing to read. In a table the
 * cells are compared place for place while the rows and cells agree, and the
 * rows when they do not, so that a number is never matched with the same number
 * in another column.
 *
 * ## Line breaks
 *
 * A line break and a space are one thing to TeX, so a re-wrapped line is no
 * change — except where a break means something: a blank line, the end of a
 * comment, and anywhere in `verbatim` and its kind.
 *
 * Pure: strings in, strings out, on both sides.
 */

export interface Segment {
  /** Whether it is the same on both sides (but for where its lines are broken). */
  same: boolean
  /** As it stands in the passage as it is. */
  old: string
  /** As it stands in the passage as it would read. */
  new: string
}

/** What the passage begins in: the same words mean another thing inside a comment, `verbatim` or a formula. */
export interface Where {
  verbatim?: boolean
  comment?: boolean
  math?: boolean
}

const VERBATIM = ['verbatim', 'verbatim*', 'Verbatim', 'BVerbatim', 'LVerbatim', 'lstlisting', 'minted', 'alltt', 'comment', 'filecontents', 'filecontents*']
const MATHS = ['equation', 'align', 'alignat', 'flalign', 'gather', 'multline', 'eqnarray', 'displaymath', 'math']
const TABLES = ['tabular', 'tabularx', 'tabulary', 'longtable', 'tabu', 'xltabular', 'supertabular', 'array']
const any = (names: readonly string[]) => names.map((one) => one.replace('*', '\\*')).join('|')
const VERB_BEGIN = new RegExp(`\\\\begin\\{(${any(VERBATIM)})\\}`, 'y')
const VERB_END = new RegExp(`\\\\end\\{(?:${any(VERBATIM)})\\}`, 'g')
const VERB_EITHER = new RegExp(`\\\\(begin|end)\\{(?:${any(VERBATIM)})\\}`, 'g')
const MATH_BEGIN = new RegExp(`\\\\begin\\{((?:${any(MATHS)})\\*?)\\}`, 'y')
const TABLE = new RegExp(`\\\\begin\\{((?:${any(TABLES)})\\*?)\\}[\\s\\S]*?\\\\end\\{\\1\\}`, 'g')

/** A formula longer than this is compared as the words in it. */
const MAX_FORMULA = 2000
const BLANK = /\n[^\S\n]*\n/

/** What every place of a text is in. Read once for a text, asked of as many places as there are. */
export function surroundings(text: string): (at: number) => Where {
  const held: [number, number][] = []
  let open = -1
  for (const found of text.matchAll(VERB_EITHER)) {
    if (found[1] === 'begin' && open === -1) open = found.index + found[0].length
    else if (found[1] === 'end' && open !== -1) {
      held.push([open, found.index])
      open = -1
    }
  }
  if (open !== -1) held.push([open, text.length])
  return (at) => {
    if (held.some(([from, to]) => from <= at && at <= to)) return { verbatim: true }
    const line = text.slice(text.lastIndexOf('\n', at - 1) + 1, at).replace(/\\[^\n]/g, '')
    if (line.includes('%')) return { comment: true }
    let before = text.slice(Math.max(0, at - 2 * MAX_FORMULA), at)
    for (let cut = BLANK.exec(before); cut; cut = BLANK.exec(before)) before = before.slice(cut.index + cut[0].length)
    before = before.replace(/\\\\/g, '').replace(/\\[$%]/g, '').replace(/%[^\n]*/g, '').replace(/\$\$/g, '$')
    const dollars = (before.match(/\$/g) ?? []).length % 2 === 1
    const opened = (a: string, b: string) => before.lastIndexOf(a) > before.lastIndexOf(b)
    return dollars || opened('\\(', '\\)') || opened('\\[', '\\]') ? { math: true } : {}
  }
}

interface Token {
  text: string
  /** What it is compared by. */
  key: string
  word: boolean
}

const WORD = /\p{N}+(?:[.,]\p{N}+)+|[\p{L}\p{N}\p{M}_]+/uy
const CITE = /\\[a-zA-Z]*(?:cite|ref|label)[a-zA-Z]*\*?(?:\[[^\]]{0,200}\])*\{[^{}]{0,400}\}/y
const VERB = /\\(?:verb\*?|lstinline(?:\[[^\]\n]*\])?)([^a-zA-Z\s*])[^\n]*?\1/y
const CONTROL = /\\(?:[a-zA-Z@]+\*?|[^a-zA-Z@]|$)/uy
const SPACE = /\s+/y
const FORMULAS = [/\$\$(?:\\[\s\S]|[^\\$])+\$\$/y, /\$(?:\\[\s\S]|[^\\$])+\$/y, /\\\((?:\\[^)]|[^\\])*?\\\)/y, /\\\[(?:\\[^\]]|[^\\])*?\\\]/y]
const ONE = /[\s\S]/uy

/** Where the lines of a piece are broken does not matter in it: its breaks as spaces. */
const unbroken = (text: string) => (text.includes('%') ? text : text.replace(/[^\S\n]*\n\s*/g, ' '))

function formulaAt(text: string, at: number, take: (pattern: RegExp) => string | null): string | null {
  MATH_BEGIN.lastIndex = at
  const name = MATH_BEGIN.exec(text)?.[1]
  const to = name ? text.indexOf(`\\end{${name}}`, at) : -1
  const formula = name && to !== -1 ? text.slice(at, to + name.length + 6) : FORMULAS.map(take).find((one) => one !== null)
  return formula && formula.length <= MAX_FORMULA && !BLANK.test(formula) ? formula : null
}

/** A passage in the units it is compared in. Every character is in one, in order. */
export function tokens(text: string, where: Where = {}): Token[] {
  const out: Token[] = []
  let at = 0
  let comment = where.comment === true
  const push = (piece: string, key = piece, word = true) => {
    out.push({ text: piece, key, word })
    at += piece.length
  }
  const take = (re: RegExp): string | null => {
    re.lastIndex = at
    return re.exec(text)?.[0] ?? null
  }
  /** Up to `end`, every character counts, and a line at a time is a thing to look at. */
  const literally = (end: number) => {
    while (at < end) {
      const piece = (take(WORD) ?? take(/[^\S\n]+|\n/y) ?? take(ONE))!.slice(0, end - at)
      push(piece, `"${piece}`, /\S/.test(piece))
    }
  }
  const verbatim = () => {
    VERB_END.lastIndex = at
    literally(VERB_END.exec(text)?.index ?? text.length)
  }
  if (where.verbatim) verbatim()
  else if (where.math) {
    const rest = /^(?:\\[^)\]]|[^\\$])*(?:\$\$?|\\\)|\\\])/.exec(text)?.[0]
    if (rest && rest.length <= MAX_FORMULA && !BLANK.test(rest)) push(rest, unbroken(rest))
  }
  while (at < text.length) {
    const space = take(SPACE)
    if (space) {
      if (BLANK.test(space)) {
        comment = false
        push(space, '\n\n', false)
      } else if (space.includes('\n')) {
        push(space, comment ? '%\n' : ' ', false)
        comment = false
      } else push(space, space, false)
      continue
    }
    if (!comment) {
      const verb = take(VERB_BEGIN)
      if (verb) {
        push(verb)
        verbatim()
        continue
      }
      const formula = formulaAt(text, at, take)
      if (formula) {
        push(formula, unbroken(formula))
        continue
      }
      const whole = take(VERB)
      if (whole) {
        push(whole)
        continue
      }
      const cited = take(CITE)
      if (cited && !BLANK.test(cited)) {
        push(cited, unbroken(cited))
        continue
      }
    }
    const control = take(CONTROL)
    if (control) {
      push(control)
      continue
    }
    const word = take(WORD)
    if (word) {
      push(word)
      continue
    }
    const one = take(ONE)!
    if (one === '%') comment = true
    push(one, one, false)
  }
  return out
}

/** Above this many pairs a stretch is not compared: all of it as it is, all of it as it would read. */
const MAX_CELLS = 1_000_000

/** The longest run the two share, in order, as pairs of indexes; null when there is too much to compare. */
function aligned(a: readonly string[], b: readonly string[]): [number, number][] | null {
  let front = 0
  while (front < a.length && front < b.length && a[front] === b[front]) front++
  let back = 0
  while (back < a.length - front && back < b.length - front && a[a.length - 1 - back] === b[b.length - 1 - back]) back++
  const n = a.length - front - back
  const m = b.length - front - back
  const pairs: [number, number][] = []
  for (let i = 0; i < front; i++) pairs.push([i, i])
  if (n && m) {
    if (n * m > MAX_CELLS) {
      /* Only added to, or only taken from: that is found however long they are. */
      const within = subsequence(a, b, front, n, m) ?? subsequence(b, a, front, m, n)?.map(([j, i]): [number, number] => [i, j])
      if (!within) return null
      pairs.push(...within)
      for (let i = back; i > 0; i--) pairs.push([a.length - i, b.length - i])
      return pairs
    }
    const cols = m + 1
    const table = new Uint32Array((n + 1) * cols)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i * cols + j] = a[front + i] === b[front + j] ? table[(i + 1) * cols + j + 1]! + 1 : Math.max(table[(i + 1) * cols + j]!, table[i * cols + j + 1]!)
      }
    }
    for (let i = 0, j = 0; i < n && j < m; ) {
      if (a[front + i] === b[front + j]) pairs.push([front + i++, front + j++])
      else if (table[(i + 1) * cols + j]! >= table[i * cols + j + 1]!) i++
      else j++
    }
  }
  for (let i = back; i > 0; i--) pairs.push([a.length - i, b.length - i])
  return pairs
}

/** Every one of `n` in `a` found, in order, among the `m` in `b`; null when one is not. */
function subsequence(a: readonly string[], b: readonly string[], from: number, n: number, m: number): [number, number][] | null {
  const pairs: [number, number][] = []
  let i = 0
  for (let j = 0; j < m && i < n; j++) if (a[from + i] === b[from + j]) pairs.push([from + i++, from + j])
  return i === n ? pairs : null
}

const textOf = (list: readonly { text: string }[], from = 0, to = list.length): string => {
  let out = ''
  for (let i = from; i < to; i++) out += list[i]!.text
  return out
}

function add(out: Segment[], same: boolean, was: string, now: string): void {
  if (!was && !now) return
  const last = out.at(-1)
  /* A change that changes nothing is none. */
  const is = same || was === now
  if (last && last.same === is) {
    last.old += was
    last.new += now
  } else out.push({ same: is, old: was, new: now })
}

/** Two lists of units as segments. Between two that are alike `other` says what is said of what is not; null where the lists are too long. */
function lined<T extends { text: string; key: string }>(a: readonly T[], b: readonly T[], other: (a: readonly T[], b: readonly T[]) => Segment[]): Segment[] | null {
  const pairs = aligned(a.map((t) => t.key), b.map((t) => t.key))
  if (!pairs) return null
  const out: Segment[] = []
  let i = 0
  let j = 0
  for (const [x, y] of [...pairs, [a.length, b.length] as [number, number]]) {
    if (i < x || j < y) for (const one of other(a.slice(i, x), b.slice(j, y))) add(out, one.same, one.old, one.new)
    if (x < a.length) add(out, true, a[x]!.text, b[y]!.text)
    i = x + 1
    j = y + 1
  }
  return out
}

const replaced = (a: readonly { text: string }[], b: readonly { text: string }[]): Segment[] => [{ same: false, old: textOf(a), new: textOf(b) }]

/** Tokens as the lines and the sentences they end: what is compared first where there is too much to compare word for word. */
function lines(list: readonly Token[]): { text: string; key: string; of: Token[] }[] {
  const out: { text: string; key: string; of: Token[] }[] = []
  let of: Token[] = []
  const close = () => {
    if (of.length) out.push({ text: textOf(of), key: of.map((t) => t.key).join('\0'), of })
    of = []
  }
  for (const t of list) {
    of.push(t)
    if (/[\n.!?]/.test(t.text)) close()
  }
  close()
  return out
}

function byWords(before: string, after: string, where: Where): Segment[] {
  const a = tokens(before, where)
  const b = tokens(after, where)
  const found =
    lined(a, b, replaced) ??
    lined(lines(a), lines(b), (x, y) => lined(x.flatMap((l) => l.of), y.flatMap((l) => l.of), replaced) ?? replaced(x, y)) ??
    replaced(a, b)
  return joined(found)
}

export const wordsIn = (text: string): number => text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0

/** How many words may stand between two changes that are read as one. */
const GAP = 3

/**
 * Changes a few words apart, as one: a sentence said another way is read whole,
 * not as every second word of it.
 *
 * Only where words are put in the place of words on both sides, and never more
 * words between than were changed: what stays must not be painted as leaving in
 * a change that only adds, nor make up most of one.
 */
function joined(list: readonly Segment[]): Segment[] {
  const out: Segment[] = []
  for (const one of list) {
    const gap = out.at(-1)
    const last = out.at(-2)
    if (!one.same && gap?.same && last && !last.same && !BLANK.test(gap.old) && !BLANK.test(gap.new)) {
      const rewords = (s: Segment) => s.old !== '' && s.new !== ''
      const size = (s: Segment) => Math.max(wordsIn(s.old), wordsIn(s.new))
      const between = wordsIn(gap.old)
      const blank = /^\s*$/.test(gap.old)
      const pure = (last.old === '' && one.old === '') || (last.new === '' && one.new === '')
      if (!pure && (blank || (rewords(last) && rewords(one) && between <= Math.min(GAP, size(last), size(one)) && (between > 0 || gap.old.length <= 2)))) {
        out.splice(-2, 2, { same: false, old: last.old + gap.old + one.old, new: last.new + gap.new + one.new })
        continue
      }
    }
    out.push({ ...one })
  }
  return out
}

/* ------------------------------------------------------------------ tables */

interface Cut {
  text: string
  /** A cell, what stands between two, or what ends a row. */
  is: 'cell' | '&' | 'row'
}

/** A table as its cells and what stands between them. `&` and `\\` inside braces, a comment or a formula are part of a cell. */
function cells(text: string): Cut[] {
  const out: Cut[] = []
  let cell = ''
  let depth = 0
  const cut = (is: Cut['is'], piece: string) => {
    out.push({ text: cell, is: 'cell' }, { text: piece, is })
    cell = ''
    depth = 0
  }
  const re = /%[^\n]*|\\\\\*?(?:\[[^\]\n]*\])?|\\[\s\S]|\$(?:\\[\s\S]|[^\\$\n])*\$|\n[^\S\n]*\n\s*|[\s\S]/gu
  for (const { 0: piece } of text.matchAll(re)) {
    if (depth <= 0 && piece === '&') cut('&', piece)
    else if (depth <= 0 && (piece.startsWith('\\\\') || BLANK.test(piece))) cut('row', piece)
    else {
      if (piece === '{') depth++
      else if (piece === '}') depth--
      cell += piece
    }
  }
  out.push({ text: cell, is: 'cell' })
  return out
}

interface Row {
  text: string
  key: string
  of: Cut[]
}

/** The rows of a table, each with what ends it. */
function rows(list: readonly Cut[]): Row[] {
  const out: Row[] = []
  let of: Cut[] = []
  const close = () => {
    const text = textOf(of)
    if (text) out.push({ text, key: unbroken(text).trim(), of })
    of = []
  }
  for (const one of list) {
    of.push(one)
    if (one.is === 'row') close()
  }
  close()
  return out
}

const alike = (a: readonly Cut[], b: readonly Cut[]) => a.length === b.length && a.every((one, i) => one.is === b[i]!.is)

function cellsSide(a: readonly Cut[], b: readonly Cut[]): Segment[] {
  const out: Segment[] = []
  a.forEach((one, i) => {
    for (const s of one.is === 'cell' ? byWords(one.text, b[i]!.text, {}) : replaced([one], [b[i]!])) add(out, s.same, s.old, s.new)
  })
  return out
}

function byTable(before: string, after: string): Segment[] {
  const a = cells(before)
  const b = cells(after)
  if (alike(a, b)) return cellsSide(a, b)
  const one = (x: readonly Row[], y: readonly Row[]): Segment[] => {
    if (x.length === y.length && x.every((row, i) => alike(row.of, y[i]!.of))) return cellsSide(x.flatMap((row) => row.of), y.flatMap((row) => row.of))
    return replaced(x, y)
  }
  return lined(rows(a), rows(b), one) ?? [{ same: false, old: before, new: after }]
}

/** Whether a passage that has no table of its own is a piece of one: its cells are divided, outside braces, comments and formulas. */
const divided = (text: string) => cells(text).some((one) => one.is === '&')

function tablesIn(text: string): { from: number; to: number }[] {
  return [...text.matchAll(TABLE)].map((found) => ({ from: found.index, to: found.index + found[0].length }))
}

function compared(before: string, after: string, where: Where): Segment[] {
  if (where.verbatim || where.comment || where.math) return byWords(before, after, where)
  const a = tablesIn(before)
  const b = tablesIn(after)
  if (a.length && a.length === b.length) {
    const out: Segment[] = []
    const put = (list: Segment[]) => { for (const s of list) add(out, s.same, s.old, s.new) }
    let i = 0
    let j = 0
    a.forEach((mine, n) => {
      const theirs = b[n]!
      put(byWords(before.slice(i, mine.from), after.slice(j, theirs.from), n === 0 ? where : {}))
      put(byTable(before.slice(mine.from, mine.to), after.slice(theirs.from, theirs.to)))
      i = mine.to
      j = theirs.to
    })
    put(byWords(before.slice(i), after.slice(j), {}))
    return out
  }
  /* A piece of a table. Not one with `\begin` in it: `&` is in many things, and what they are is not known. */
  if (!a.length && !b.length && !/\\begin\{/.test(before + after) && divided(before) && divided(after)) return byTable(before, after)
  return byWords(before, after, where)
}

const known = new Map<string, Segment[]>()
const MAX_KNOWN = 600

/** What differs, as segments of both texts. The same list for the same texts: it is asked for on every keystroke. */
export function changesBetween(before: string, after: string, where: Where = {}): readonly Segment[] {
  const key = `${where.verbatim ? 'v' : where.comment ? 'c' : where.math ? 'm' : ''}\0${before.length}\0${before}${after}`
  const had = known.get(key)
  if (had) return had
  const out: Segment[] = []
  if (before === after) add(out, true, before, after)
  else for (const one of compared(before, after, where)) add(out, one.same, one.old, one.new)
  known.set(key, out)
  if (known.size > MAX_KNOWN) known.delete(known.keys().next().value!)
  return out
}

/** Whether lines are broken elsewhere and nothing is said of it: in some of what is the same, or in all there is. */
export function rewrapped(list: readonly Segment[]): 'also' | 'only' | null {
  if (!list.some((one) => one.same && one.old !== one.new)) return null
  return list.some((one) => !one.same) ? 'also' : 'only'
}
