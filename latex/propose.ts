/**
 * A change somebody has SUGGESTED to a paper, which is a different thing from a
 * change that has been made.
 *
 * ## Why a proposal is a type at all, rather than an edit with a flag on it
 *
 * `Edit` in `store.ts` is a thing the door is being asked to do now. A proposal
 * is a thing an agent thinks ought to happen, sitting in front of a person who
 * has not answered yet. The two differ in every property that matters: an edit
 * has no identity, because it is over as soon as it lands, and a proposal must
 * have one, because it is going to be referred to twice — once to draw it and
 * once to answer it. An edit carries no explanation, because the person making
 * it is the person reading it; a proposal carries a sentence, because it is a
 * suggestion from somebody who is not in the room.
 *
 * And, decisively: an edit is applied against the file it was measured on, in
 * the same breath. A proposal SITS, while the file it was measured against may
 * be edited by the author in a real editor, by another container, or by an
 * earlier proposal being accepted. So it carries `was` — the hash the door
 * already demands — and that is what makes it safe to hold one at all.
 *
 * ## Everything here is pure, and that is where the concurrency rules live
 *
 * `rebase` below is the whole of the answer to "what happens to the second
 * proposal when the first is accepted". It is arithmetic over two ranges with
 * no filesystem in it, which is what lets the answer be a test rather than a
 * paragraph.
 */

import { bytesOf, narrow } from './edit.ts'
import { propose, rebase } from './proposal-range.ts'

export { propose, rebase, type Proposed } from './proposal-range.ts'

/**
 * How many proposals one paper may hold at once: no number. It was 24, and a
 * limit that refuses an agent's twenty-fifth suggestion is a limit on being
 * helpful, not a protection. What protects this server is the size of one
 * request and of one file (`MAX_EDIT_BYTES`, `MAX_TEX_BYTES`); nothing counts
 * suggestions, and nothing is refused or dropped for there being many.
 */
export const MAX_PENDING = Number.POSITIVE_INFINITY

/** A change to one file of one paper, suggested and not yet answered. */
export interface Proposal {
  /** This process's name for it. Referred to twice: to draw it, to answer it. */
  id: string
  /** Relative to the paper's root, and a file the paper itself names. */
  file: string
  /** Byte offsets into that file, as it was when this was measured. */
  from: number
  to: number
  /** What goes there. Empty is a deletion, which is an ordinary proposal. */
  text: string
  /** The bytes this would replace, kept so the page can draw what leaves. */
  was_text: string
  /** SHA-256 of the whole file as it was measured — `Paper.hashes[file]`. */
  was: string
  /** One sentence from whoever proposed it, shown beside the change. */
  why: string
  /** Who says so. Free text, bounded, and never trusted for anything. */
  by: string
  /** When it arrived, so the page can order several of them. */
  at: number
  /**
   * What the proposer literally asked for, kept so the proposal can be
   * measured AGAIN.
   *
   * `from`, `to`, `text` and `was_text` are the narrowed answer to "replace
   * this text with that text", and they are the right thing to draw and to
   * write. They are the wrong thing to keep when the file has been rewritten by
   * somebody this process did not see — an author in a real editor, a merge —
   * because there is no arithmetic that moves a byte range across a change
   * whose shape nobody knows. What CAN be done is what was done the first time:
   * find the quoted text in the file as it now is, exactly once, and narrow it
   * again. `refile` does that, and this is the only reason the pair is kept.
   *
   * Optional, because a proposal is a value a test can build by hand and a
   * field every fixture has to invent is a field that will be invented wrongly;
   * a proposal without it cannot be measured again and is dropped instead,
   * which is the answer it would have got before this field existed.
   */
  asked?: { find: string; replace: string }
  /**
   * SHA-256 of the revision token `propose_edit` handed the filer. It is how a
   * later `revise_edit` / `withdraw_edit` proves it is the same filer: the door
   * has no other identity. Only the hash is kept, and it never leaves the
   * server — `pendingFor` strips it from everything a page or an agent reads.
   * Absent on a suggestion with no filer to speak for it, which therefore
   * cannot be revised by an agent (the author can still answer it).
   */
  tokenHash?: string
  /**
   * Hashes of the tokens of later calls that revised this one on their own
   * (`propose_edit` again from the same filer): every token this suggestion
   * has been handed out under still proves its filer, and none is ever kept.
   */
  tokenHashes?: string[]
  /**
   * Shared by the reviewable changes that are about the same words — two
   * filers' suggestions, a suggestion and a change already in the file — so
   * the page draws ONE item with every version in it, and answering it
   * answers all of them. Set when read (`doors.ts`), never stored.
   */
  alt?: string
  /** When the filer last revised it, and how many times. Absent = never. */
  revisedAt?: number
  revisions?: number
  /**
   * Suggestions with the same group are taken together: accepting or rejecting
   * one answers all of them, and they apply all or none. A move is an insert
   * and a delete filed under one group.
   */
  group?: string
  /**
   * Set when the quoted text is no longer in the file exactly once, as it was
   * when this was suggested. The suggestion is KEPT and shown, and `Accept` is
   * held back, because applying it would be a guess:
   *
   *  - `changed`: the text was partly rewritten; `from`..`to` is the nearest
   *    stretch that still matches, drawn so the person sees where it was about;
   *  - `ambiguous`: the whole quoted text now appears more than once;
   *    `from`..`to` is the occurrence nearest where it used to be;
   *  - `gone`: nothing of it is left to point at. It is listed, never drawn.
   *
   * Absent = measured exactly. Cancelling is always possible.
   */
  held?: 'changed' | 'ambiguous' | 'gone'
  /** What kind of reviewable change this is. Absent = a suggestion an agent filed (staged). See `review.ts`. */
  kind?: 'staged' | 'disk' | 'new' | 'deleted'
  /** Whether the author wrote the reason (or the new text) rather than the filer. */
  adjusted?: boolean
  /** Whether the paper compiles with this change (its group) in it. Set when read (`doors.ts`), never stored, and no part of its words. */
  check?: Check
}

/** What became of compiling the paper, in a scratch copy, with a change in it: `compile/check.ts`. */
export interface Check {
  /**
   *  - `ok`: it compiles; `fixes`: it does, and without the change it does not;
   *  - `breaks`: it compiles now, and would not with the change;
   *  - `already`: it does not compile with the change, and the change is not known to be why;
   *  - `checking`, `later`: not known yet; `none`: not checked, and not going to be as things are.
   */
  state: 'ok' | 'fixes' | 'breaks' | 'already' | 'checking' | 'later' | 'none'
  /** In words, the first error among them. Text: part of it is the engine's, about words nobody has accepted. */
  says: string
  /** The first error as the engine said it, with where it is, when that is what `says` names. */
  first?: string
}

/**
 * The same proposal, measured against a file that changed under it — or
 * `null`, when it no longer describes anything in that file.
 *
 * ## This is the answer to an OUTSIDE change, and `rebase` is not
 *
 * `rebase` shifts a range by the length of an edit this process made itself,
 * which is exact and needs no search. An author saving a chapter from their
 * editor, or a `git merge` landing, is a change with no known shape: the hash
 * on the proposal stops matching the file and nothing here knows what moved.
 * Every pending proposal on that file is then refused by `writeRange`, exactly
 * as it should be, and would sit on the page un-acceptable forever.
 *
 * So it is filed AGAIN, by the same rule the door applied when it was filed
 * the first time: the text the proposer quoted has to appear in the file
 * exactly once, and the differing middle of it is the range. That is not the
 * "re-diff against the new file" guess that `rebase`'s essay refuses — that
 * guess searched for the narrowed text, which is often one word and lands on
 * any of its occurrences. This searches for the whole quoted window and
 * refuses ambiguity, so a proposal that survives is about the one place its
 * window still names. A proposal whose window is gone — because the author
 * rewrote the sentence, or applied the very change themselves — is dropped,
 * and the page says so.
 *
 * Restamped with the file's hash so the door will accept it. That is the
 * right stamp, because these offsets were just measured against that file.
 *
 * And whole: "two agents want" is in "two agents wanted", and is not the passage
 * it was. `beside` is what of a word stood beside the quote when it was last
 * measured (`Rest`); nothing, unless the agent quoted half a word.
 */
export function refile(proposal: Proposal, source: string, hash: string, beside: Rest = NO_REST): Proposal | null {
  if (!proposal.asked) return null
  const again = propose(source, proposal.asked.find, proposal.asked.replace)
  if ('why' in again) return null
  if (!sameRest(restIn(source, proposal.asked.find), beside)) return null
  const { held: _was, ...rest } = proposal
  return { ...rest, from: again.from, to: again.to, text: again.text, was_text: again.was_text, was: hash }
}

/**
 * What of a word stands beside a quote, on either side: '' and '' for a quote
 * of whole words, which is nearly all of them.
 *
 * A quote is found again as characters, and characters are found inside other
 * words: "agents want" in "agents wanted". Those are not the words the filer
 * quoted, and what it proposed in their place runs together with what is left
 * of them ("one agent wantsed"). So a quote is whole only while what is joined
 * to it is what it was. A letter, a digit and an accent join; so do a hyphen or
 * an apostrophe between letters, a point between digits, and a backslash to
 * what follows it. A space, other punctuation and the rest of LaTeX do not.
 */
export interface Rest {
  left: string
  right: string
}

const NO_REST: Rest = { left: '', right: '' }
/** As much of one side as is looked at: longer than any word. */
const REACH = 256

const sameRest = (a: Rest, b: Rest): boolean => a.left === b.left && a.right === b.right

/** Whether two stretches of source, put together, make one word where they meet. */
export function joined(left: string, right: string): boolean {
  const l = left.slice(-8)
  const r = right.slice(0, 8)
  if (!l || !r) return false
  return (
    (/[\p{L}\p{N}\p{M}_]$/u.test(l) && /^(?:[\p{L}\p{N}\p{M}_]|[-'’‐‑][\p{L}\p{N}])/u.test(r)) ||
    (/[\p{L}\p{N}\p{M}][-'’‐‑]$/u.test(l) && /^[\p{L}\p{N}]/u.test(r)) ||
    (/\p{N}$/u.test(l) && /^[.,]\p{N}/u.test(r)) ||
    (/\p{N}[.,]$/u.test(l) && /^\p{N}/u.test(r)) ||
    /^\p{M}/u.test(r) ||
    /(?:^|[^\\])(?:\\\\)*\\$/.test(left.slice(-REACH))
  )
}

const unitsAt = (text: string, at: number): number => (text.codePointAt(at)! > 0xffff ? 2 : 1)

function restBetween(before: string, quote: string, after: string): Rest {
  const head = (quote + after).slice(0, REACH)
  const tail = (before + quote).slice(-REACH)
  let i = 0
  while (i < after.length && joined(tail + after.slice(0, i), after.slice(i))) i += unitsAt(after, i)
  let j = before.length
  while (j > 0 && joined(before.slice(0, j), before.slice(j) + head)) j -= j > 1 ? unitsAt(before, j - 2) : 1
  return { left: before.slice(j), right: after.slice(0, i) }
}

/** What of a word stands beside this range of bytes. */
export function restOf(bytes: Buffer, from: number, to: number): Rest {
  return restBetween(bytes.toString('utf8', Math.max(0, from - REACH), from), bytes.toString('utf8', from, to), bytes.toString('utf8', to, to + REACH))
}

/** What of a word stands beside a quote that is in the text once. */
export function restIn(source: string, find: string): Rest {
  const at = source.indexOf(find)
  if (at === -1) return NO_REST
  return restBetween(source.slice(Math.max(0, at - REACH), at), find, source.slice(at + find.length, at + find.length + REACH))
}

/**
 * Where the passage a suggestion quotes is (bytes), in the text it was measured
 * against; the words it changes, for one kept without a quote. Null when what is
 * kept of it does not add up, and it has no place that can be trusted.
 */
export function passageOf(p: Pick<Proposal, 'from' | 'to' | 'text' | 'was_text' | 'asked'>): { from: number; to: number } | null {
  if (!p.asked) return { from: p.from, to: p.to }
  const change = narrow(p.asked.find, p.asked.replace)
  if (!change || change.text !== p.text || p.asked.find.slice(change.at, change.upto) !== p.was_text) return null
  const from = p.from - bytesOf(p.asked.find.slice(0, change.at))
  return { from, to: from + bytesOf(p.asked.find) }
}

/** Whether the whole passage a suggestion quotes stands at its place in these bytes. What is written from a suggestion is written only then. */
export function standsIn(p: Proposal, bytes: Buffer): boolean {
  const at = passageOf(p)
  if (!at || at.from < 0 || at.to > bytes.length) return false
  return bytes.subarray(at.from, at.to).equals(Buffer.from(p.asked?.find ?? p.was_text, 'utf8'))
}

/** The bytes with these ranges replaced, all of them ranges of the bytes as they are. */
export function withRanges(bytes: Buffer, edits: readonly { from: number; to: number; text: string }[]): Buffer {
  let out = bytes
  /* From the end backwards, so a splice moves nothing still to come. */
  for (const one of [...edits].sort((a, b) => b.from - a.from || b.to - a.to)) {
    out = Buffer.concat([out.subarray(0, one.from), Buffer.from(one.text, 'utf8'), out.subarray(one.to)])
  }
  return out
}

/** One change made to a file, or several made in one write: each range is of the file before. */
export interface Applied {
  file: string
  /** The hash of the file before. */
  was: string
  edits: readonly { from: number; to: number; text: string }[]
  before: Buffer
  after: Buffer
}

/** Whether what was changed is in the passage a suggestion quotes, with the word it begins and the one it ends in, or right beside it. */
export function touchesPassage(p: Proposal, applied: Pick<Applied, 'edits' | 'before'>): boolean {
  const at = passageOf(p)
  if (!at) return true
  const rest = restOf(applied.before, at.from, at.to)
  const from = at.from - bytesOf(rest.left)
  const to = at.to + bytesOf(rest.right)
  return applied.edits.some((one) => one.from <= to && one.to >= from)
}

/**
 * A suggestion, moved onto a file this program has just changed.
 *
 * What was changed elsewhere is arithmetic (`rebase`), and exact. What was
 * changed in the passage it quotes, or right beside it, is not: the two ranges
 * may share no byte and the passage still be gone. "two agents want" → "one
 * agent wants" and "agents want" → "agents wanted" touch without overlapping,
 * and moving the second by the length of the first made "one agent wantsed". So
 * such a suggestion is looked for again by its own words, as after a change on
 * disk (`relocate`): whole and in one place, it is there; otherwise it is held.
 * So is one that was measured against another text, or is held already: no
 * arithmetic is about those.
 *
 * @param rest what stood beside its quote when it was last measured, for one whose place in `before` is not known
 */
export function carry(p: Proposal, applied: Applied, hash: string, rest?: Rest): Proposal {
  if (p.file !== applied.file) return p
  const at = p.held || p.was !== applied.was || !standsIn(p, applied.before) ? null : passageOf(p)
  if (!at) return relocate(p, applied.after.toString('utf8'), hash, rest)
  const beside = restOf(applied.before, at.from, at.to)
  const touched = touchesPassage(p, applied)
  if (touched && p.asked) return relocate(p, applied.after.toString('utf8'), hash, beside)
  let moved: Proposal | null = p
  /* Latest range first, so what is still to come keeps its coordinates. */
  for (const one of [...applied.edits].sort((x, y) => y.from - x.from || y.to - x.to)) moved = moved && rebase(moved, { file: p.file, ...one }, hash)
  /* Without a quote there are only the words it changes to look at; an insertion has none. */
  if (moved && touched && (p.from === p.to || !sameRest(restOf(applied.after, moved.from, moved.to), beside))) moved = null
  return moved ?? relocate(p, applied.after.toString('utf8'), hash, beside)
}

/**
 * Two changes of one group that would run together: they touch, one quotes words
 * the other changes, and what each puts there makes one word with the other.
 * Answers that word. Each is right about the text as it is, and what they would
 * write together is neither's ("wants" and "ed").
 */
export function runsTogether(
  members: readonly { from: number; to: number; text: string; passage: { from: number; to: number } | null }[],
): string | null {
  for (const a of members) {
    for (const b of members) {
      if (a === b || a.to !== b.from || !joined(a.text, b.text)) continue
      const quotes = (p: typeof a, q: typeof a) => p.passage !== null && p.passage.from < q.to && q.from < p.passage.to
      if (quotes(a, b) || quotes(b, a)) return `${/\S*$/.exec(a.text.slice(-60))![0]}${/^\S*/.exec(b.text.slice(0, 60))![0]}`
    }
  }
  return null
}

/** The shortest stretch of a quote worth pointing at: shorter than this matches by accident. */
const MIN_ANCHOR = 12

/**
 * `refile`, and when that finds nothing exactly once, the nearest honest
 * answer: never a drop.
 *
 *  1. The whole quote exactly once: filed again, as `refile` does. Where it has
 *     run together with what now stands beside it, `changed`, over those words.
 *  2. The whole quote more than once: the occurrence nearest where it was,
 *     `ambiguous`.
 *  3. Part of it: the longest stretch of its start or its end that is still in
 *     the file (at least a word's worth, and a fifth of it), nearest where it
 *     was, `changed`.
 *  4. Nothing: `gone`, with no place.
 *
 * 2 to 4 keep the proposal and hold its Accept back; none of them guesses a
 * byte to write.
 */
export function relocate(proposal: Proposal, source: string, hash: string, rest: Rest = NO_REST): Proposal {
  const exact = refile(proposal, source, hash, rest)
  if (exact) return exact
  const keep = (extra: Partial<Proposal>): Proposal => ({ ...proposal, was: hash, ...extra })
  /* Without the quote there is nothing to look for. */
  const find = proposal.asked?.find
  if (!find) return keep({ held: 'gone', from: 0, to: 0, was_text: '' })
  const hint = proposal.from
  const near = (needle: string): number => {
    let best = -1
    let bestAway = Infinity
    for (let at = source.indexOf(needle); at !== -1; at = source.indexOf(needle, at + 1)) {
      const away = Math.abs(bytesOf(source.slice(0, at)) - hint)
      if (away < bestAway) {
        best = at
        bestAway = away
      }
    }
    return best
  }
  const placed = (char: number, length: number, held: 'changed' | 'ambiguous'): Proposal => {
    const text = source.slice(char, char + length)
    const from = bytesOf(source.slice(0, char))
    return keep({ held, from, to: from + bytesOf(text), was_text: text })
  }
  if (find && source.includes(find)) {
    const at = near(find)
    if (at !== -1) return placed(at, find.length, source.indexOf(find) === source.lastIndexOf(find) ? 'changed' : 'ambiguous')
  }
  /* Longest agreeing start and end: monotone, so a binary search finds each. */
  const longest = (of: (n: number) => string): number => {
    let lo = 0
    let hi = find.length - 1
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (source.includes(of(mid))) lo = mid
      else hi = mid - 1
    }
    return lo
  }
  const floor = Math.max(MIN_ANCHOR, Math.ceil(find.length * 0.2))
  const head = longest((n) => find.slice(0, n))
  const tail = longest((n) => find.slice(find.length - n))
  const useHead = head >= floor && head >= tail
  const useTail = !useHead && tail >= floor
  /* What matched pins down where the quote began (or ended); the passage is
     drawn as long as the quote was, so what was rewritten inside it is inside
     the mark — and meets whatever somebody changed there. */
  if (useHead) {
    const at = near(find.slice(0, head))
    if (at !== -1) return placed(at, Math.min(find.length, source.length - at), 'changed')
  }
  if (useTail) {
    const piece = find.slice(find.length - tail)
    const at = near(piece)
    if (at !== -1) {
      const end = at + tail
      const start = Math.max(0, end - find.length)
      return placed(start, end - start, 'changed')
    }
  }
  return keep({ held: 'gone', from: 0, to: 0, was_text: '' })
}
