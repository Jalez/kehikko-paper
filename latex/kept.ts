/**
 * What a suggestion does to the text around its words, and whether a later
 * version of it takes away text the earlier one left alone.
 *
 * A suggestion is stored as a whole passage and what replaces it, and shown as
 * the words that differ. An agent that took the shown words for the suggestion
 * and revised it with only those deleted the rest of the passage, and nothing on
 * the way said so (#90). This file is the two answers to that: the change in
 * lines, for every reply about a suggestion, and `lostBetween`, for the refusal.
 *
 * Pure: strings in, strings out.
 */

interface Token {
  text: string
  /** Where it is in its string. */
  at: number
}

/**
 * A passage in the units a revision is compared in: words, control sequences,
 * single characters — and the line breaks that MEAN something. Plain white space
 * is left out, so a re-wrapped line loses nothing; a blank line (a paragraph
 * break) and the end of a comment are tokens, because losing one runs two
 * paragraphs together or takes the next line into the comment.
 */
export function marks(text: string): Token[] {
  const out: Token[] = []
  const re = /\\(?:[a-zA-Z@]+\*?|[^a-zA-Z@])|\n[^\S\n]*\n\s*|\n|\s|[\p{L}\p{N}_]+|./gsu
  let comment = false
  for (const found of text.matchAll(re)) {
    const piece = found[0]
    if (/^\s+$/.test(piece)) {
      if (/\n[^\S\n]*\n/.test(piece)) out.push({ text: '\n\n', at: found.index })
      else if (piece === '\n' && comment) out.push({ text: '\n', at: found.index })
      if (piece.includes('\n')) comment = false
      continue
    }
    if (piece === '%') comment = true
    out.push({ text: piece, at: found.index })
  }
  return out
}

/** Above this many pairs an alignment is not worked out; the callers say what they do instead. */
const MAX_CELLS = 4_000_000

/**
 * The longest run of tokens the two sides share, in order, as pairs of indexes —
 * or null when there are too many to compare. `heavy` tokens of `a` are matched
 * before any number of others, so a token that has to stay is only called lost
 * when no reading of the two texts keeps it.
 */
function align(a: readonly string[], b: readonly string[], heavy?: readonly boolean[]): [number, number][] | null {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let enda = a.length
  let endb = b.length
  while (enda > start && endb > start && a[enda - 1] === b[endb - 1]) {
    enda--
    endb--
  }
  const n = enda - start
  const m = endb - start
  if (n * m > MAX_CELLS) return null
  const pairs: [number, number][] = []
  for (let i = 0; i < start; i++) pairs.push([i, i])
  const cols = m + 1
  const heavyWeight = Math.min(n, m) + 1
  const table = new Float64Array((n + 1) * cols)
  for (let i = n - 1; i >= 0; i--) {
    const weight = heavy?.[start + i] ? heavyWeight : 1
    for (let j = m - 1; j >= 0; j--) {
      const skip = Math.max(table[(i + 1) * cols + j]!, table[i * cols + j + 1]!)
      table[i * cols + j] = a[start + i] === b[start + j] ? Math.max(skip, weight + table[(i + 1) * cols + j + 1]!) : skip
    }
  }
  for (let i = 0, j = 0; i < n && j < m; ) {
    const here = table[i * cols + j]!
    if (here === table[(i + 1) * cols + j]!) i++
    else if (here === table[i * cols + j + 1]!) j++
    else {
      pairs.push([start + i, start + j])
      i++
      j++
    }
  }
  for (let i = enda, j = endb; i < a.length; i++, j++) pairs.push([i, j])
  return pairs
}

const words = (tokens: readonly Token[]) => tokens.map((t) => t.text)

/** The stretches of `text` whose tokens are picked, each as it is written there. */
function stretches(text: string, tokens: readonly Token[], picked: (i: number) => boolean): string[] {
  const out: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    if (!picked(i)) continue
    let last = i
    while (last + 1 < tokens.length && picked(last + 1)) last++
    const end = tokens[last]!.at + tokens[last]!.text.length
    out.push(text.slice(tokens[i]!.at, end))
    i = last
  }
  return out
}

/** How many of each token, for the comparison of two texts too long to align. */
function counted(tokens: readonly Token[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const t of tokens) out.set(t.text, (out.get(t.text) ?? 0) + 1)
  return out
}

/** The words and markup of `before` that `after` does not have, each stretch as written. */
export function removedFrom(before: string, after: string): string[] {
  const a = marks(before)
  const b = marks(after)
  const pairs = align(words(a), words(b))
  if (pairs === null) return [before]
  const stays = new Set(pairs.map(([i]) => i))
  return stretches(before, a, (i) => !stays.has(i))
}

/** Braces opened less braces closed; an escaped one is not a brace. */
function balance(text: string): number {
  let open = 0
  for (const t of marks(text)) open += t.text === '{' ? 1 : t.text === '}' ? -1 : 0
  return open
}

export interface Lost {
  /** Text of the passage the earlier version left in place and the later one does not have. */
  text: string[]
  /** Whether part of that went with less put in its place than was taken: a deletion rather than a rewording. */
  shrinks: boolean
  /** The later version leaves the file with braces out of balance where the earlier one did not. */
  braces: boolean
}

/**
 * What `later` takes away from `passage` that `earlier` left there, or null when
 * it takes nothing. `outside` is the rest of the file's text, for the brace count.
 *
 * What the earlier version ADDED may go: it was never in the paper. Text it
 * already removed may stay removed.
 */
export function lostBetween(passage: string, earlier: string, later: string, outside = ''): Lost | null {
  const was = marks(passage)
  const first = marks(earlier)
  const now = marks(later)
  const rest = balance(outside)
  const braces = Math.abs(rest + balance(later)) > Math.abs(rest + balance(earlier))

  const keptPairs = align(words(was), words(first))
  /* Which tokens of the EARLIER version are the paper's own. */
  const own = new Map((keptPairs ?? []).map(([i, j]) => [j, i]))
  const matched = keptPairs && align(words(first), words(now), first.map((_, j) => own.has(j)))
  if (!keptPairs || !matched) {
    /* Too long to line up: count instead. What both had and the new one has fewer of is gone. */
    const a = counted(was)
    const b = counted(first)
    const c = counted(now)
    const gone = [...a].filter(([t, n]) => Math.min(n, b.get(t) ?? 0) > (c.get(t) ?? 0)).map(([t]) => t)
    return gone.length || braces ? { text: gone, shrinks: gone.length > 0, braces } : null
  }

  const stays = new Set(matched.map(([j]) => j))
  const lostWas = new Set([...own].filter(([j]) => !stays.has(j)).map(([, i]) => i))
  let shrinks = false
  /* Between two matches: how many of the paper's own tokens went, and how many came. */
  const ends: [number, number][] = [...matched, [first.length, now.length]]
  let j0 = 0
  let k0 = 0
  for (const [j, k] of ends) {
    let went = 0
    for (let at = j0; at < j; at++) {
      if (!own.has(at)) continue
      went++
      /* Markup is never reworded: a control sequence, a brace, a cell or a break that went is a deletion. */
      if (/^[\\{}&$%^~#\n]/.test(first[at]!.text)) shrinks = true
    }
    if (went > k - k0) shrinks = true
    j0 = j + 1
    k0 = k + 1
  }
  if (!lostWas.size && !braces) return null
  return { text: stretches(passage, was, (i) => lostWas.has(i)), shrinks, braces }
}

/** As much of a change as one reply prints; the whole pair is in `list_proposals`. */
const MAX_SHOWN = 12_000

const clip = (text: string): string =>
  text.length <= MAX_SHOWN ? text : `${text.slice(0, MAX_SHOWN)}\n… ${(text.length - MAX_SHOWN).toLocaleString('en')} more characters; list_proposals prints the whole find and replace.`

/**
 * The change a suggestion makes to a file, as an agent reads it back: the lines
 * that go (`-`) and the lines that come (`+`), whole lines as they are in the
 * file, and then everything removed named on its own, so that a deletion is not
 * something to be found by comparing.
 */
export function changeSaid(file: string, source: string, find: string, replace: string): string {
  const at = source.indexOf(find)
  const from = at === -1 ? 0 : source.lastIndexOf('\n', at - 1) + 1
  const upto = at === -1 ? 0 : source.indexOf('\n', at + find.length)
  const before = at === -1 ? find : source.slice(from, upto === -1 ? source.length : upto)
  const after = at === -1 ? replace : source.slice(from, at) + replace + source.slice(at + find.length, upto === -1 ? source.length : upto)
  const a = before.split('\n')
  const b = after.split('\n')
  const pairs = align(a, b) ?? []
  const lines: string[] = []
  let i = 0
  let j = 0
  for (const [x, y] of [...pairs, [a.length, b.length] as [number, number]]) {
    while (i < x) lines.push(`- ${a[i++]}`)
    while (j < y) lines.push(`+ ${b[j++]}`)
    i = x + 1
    j = y + 1
  }
  const removed = removedFrom(find, replace)
  return [
    `The change to ${file} as it now stands (- goes, + comes):`,
    clip(lines.length ? lines.join('\n') : '(no line changes)'),
    removed.length ? `Removed: ${clip(removed.map((r) => JSON.stringify(r)).join(', '))}` : 'Removed: nothing.',
  ].join('\n')
}
