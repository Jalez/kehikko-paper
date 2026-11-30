import { hashText } from 'kehikot-module-protocol/proposals'

import type { Proposal } from './propose.ts'

/**
 * What a person saw when they answered a change.
 *
 * A change keeps its id while its words change: an agent revises its suggestion,
 * somebody writes over a file again, a group gets another member. An answer that
 * named only the id was an answer to whatever stood under it when it arrived. So
 * the page sends the words it drew, as fingerprints, and the server answers only
 * what still reads so (#90). The same function on both sides; pure.
 */

/** The words of one change, as a fingerprint. Not where it is, nor its reason: neither changes what would be written. */
export function wordsOf(p: Proposal): string {
  const kind = p.kind ?? 'staged'
  /* A whole file has no words in the list: what it held, by its hash. */
  if (kind === 'new' || kind === 'deleted') return hashText(JSON.stringify([kind, p.file, p.was]))
  if (kind === 'disk') return hashText(JSON.stringify([kind, p.file, p.text, p.was_text]))
  return hashText(JSON.stringify([kind, p.file, p.asked?.find ?? '', p.asked?.replace ?? p.text]))
}

/** Everything that may go with a change when it is answered: its group, the versions of its passage, and theirs. */
export function relatedTo<P extends Pick<Proposal, 'id' | 'group' | 'alt'>>(list: readonly P[], id: string): P[] {
  const found = new Set(list.filter((p) => p.id === id))
  for (let before = -1; before !== found.size; ) {
    before = found.size
    const groups = new Set([...found].map((p) => p.group).filter(Boolean))
    const alts = new Set([...found].map((p) => p.alt).filter(Boolean))
    for (const p of list) if ((p.group && groups.has(p.group)) || (p.alt && alts.has(p.alt))) found.add(p)
  }
  return [...found]
}

/** What an answer to `id` says was seen, from the list the page drew. */
export function seenOf(list: readonly Proposal[], id: string): Record<string, string> {
  return Object.fromEntries(relatedTo(list, id).map((p) => [p.id, wordsOf(p)]))
}

/** Whether every one of these reads as the answer says it did. */
export function allSeen(needed: readonly Proposal[], seen: unknown): boolean {
  if (!seen || typeof seen !== 'object') return false
  const said = seen as Record<string, unknown>
  return needed.every((p) => Object.hasOwn(said, p.id) && said[p.id] === wordsOf(p))
}

/** What the person is told when it did not. */
export const LOOK_AGAIN = 'That changed while it was on the screen, so nothing was answered. It is shown as it is now: look at it again.'
