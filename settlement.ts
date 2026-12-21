import { type Proposal } from './latex/propose.ts'
import { storeTrouble, pending, key, heldFor, type Settled, type Outcome, outcomes, note, drop } from './proposal-store.ts'


/** Recent outcomes of one paper, newest first. */
export function outcomesFor(project: string, epic: string): Outcome[] {
  return [...(outcomes.get(key(project, epic)) ?? [])].reverse()
}

/**
 * Give, change or clear (`''`) the person's reason on a suggestion they
 * declined, and on every suggestion declined with it in its group. Answers the
 * outcomes changed, or why not.
 */
export function setDeclinedReason(
  project: string,
  epic: string,
  id: string,
  reason: string,
): { ok: true; changed: Outcome[] } | { ok: false; why: string } {
  const at = key(project, epic)
  const trouble = storeTrouble(project, epic)
  if (trouble) return { ok: false, why: trouble }
  const list = outcomes.get(at) ?? []
  const one = list.find((o) => o.id === id)
  if (!one) return { ok: false, why: 'There is no answered suggestion by that name on this paper any more.' }
  if (one.state !== 'rejected') return { ok: false, why: 'Only a declined suggestion carries a reason for declining.' }
  const now = Date.now()
  const changed: Outcome[] = []
  const next = list.map((o) => {
    const mate = o.id === id || (one.group !== undefined && o.group === one.group && o.state === 'rejected')
    if (!mate) return o
    const { declinedReason: _was, ...rest } = o
    const kept: Outcome = { ...rest, ...(reason ? { declinedReason: reason } : {}), reasonAt: now }
    changed.push(kept)
    return kept
  })
  outcomes.set(at, next)
  return { ok: true, changed }
}

/** The person took these accepted suggestions back: said to the agent that filed them, in `list_proposals`. */
export function noteUndone(project: string, epic: string, ids: readonly string[]): void {
  const at = key(project, epic)
  const list = outcomes.get(at) ?? []
  if (!list.some((o) => ids.includes(o.id))) return
  outcomes.set(at, list.map((o) => (ids.includes(o.id) && o.state === 'accepted' ? { ...o, undoneAt: Date.now() } : o)))
}

/**
 * What became of the suggestions that went without being accepted, newest first (#72): declined
 * by the person, set aside because the person accepted a change to the same words, or withdrawn by
 * the agent that filed it. Three different things, and the page says which: a list that called all
 * of them "declined" made a decision nobody took look like the person's. A suggestion dropped
 * because the text it was about changed is said where it happens and not here.
 *
 * The history (2.26.1): every one still kept (`MAX_OUTCOMES` outcomes of a paper), not an hour of
 * them. The page shows it only when asked, under the Changes pane's Declined; it was drawn over
 * the source until then, and piled up there.
 */
export function declinedKept(project: string, epic: string): Outcome[] {
  const seen = new Set<string>()
  return outcomesFor(project, epic).filter((o) => {
    const listed = o.state === 'rejected' || o.state === 'withdrawn' || (o.state === 'dropped' && o.supersededBy !== undefined)
    if (!listed) return false
    /* A group is one decision: listed once, by its first member. */
    if (o.group) {
      if (seen.has(o.group)) return false
      seen.add(o.group)
    }
    return true
  })
}

/**
 * The place token of the session that filed a suggestion, when its call came
 * with one: who to tell when the person answers. Held in this process's memory
 * only and never written — a token speaks for a running session, and a
 * restart forgets it, which costs a courtesy notice, never a decision.
 */
const filers = new Map<string, string>()
const MAX_FILERS = 500

export function rememberFiler(id: string, token: string | null): void {
  if (!token) return
  filers.delete(id)
  filers.set(id, token)
  while (filers.size > MAX_FILERS) filers.delete(filers.keys().next().value!)
}

/** The filing session's place token, or null. Server-side only; never put it in a response. */
export function filerOf(id: string): string | null {
  return filers.get(id) ?? null
}

/** One outcome by id across a whole project (any epic), or null. */
export function outcomeById(project: string, id: string): Outcome | null {
  for (const at of pending.keysFor(project)) {
    const found = (outcomes.get(at) ?? []).find((o) => o.id === id)
    if (found) return found
  }
  return null
}

/**
 * Answer a suggestion: forget it as pending and remember what became of it.
 * `final` is what was written, when the author changed the text first.
 */
export function settle(
  project: string,
  epic: string,
  id: string,
  state: Settled,
  extra: Partial<Outcome> = {},
): void {
  const one = heldFor(project, epic).find((p) => p.id === id)
  if (one) note(project, epic, one, state, extra)
  if (one && state === 'rejected') keepForUndo(key(project, epic), one)
  drop(project, epic, id)
  /* Told after it has left the pending list, so a listener asking what is still open does not count it. */
  const outcome = one ? (outcomes.get(key(project, epic)) ?? []).findLast((o) => o.id === id) : undefined
  if (outcome) {
    for (const listener of settledListeners) {
      try {
        listener(project, epic, outcome)
      } catch {
        /* A listener that failed is its own problem, not the decision's. */
      }
    }
  }
}

/**
 * How long after Decline the person can take it back (2.26.1): the page offers Undo for this
 * long, and the agent that filed it is told once it is over (`tell.ts`), so an Undo is never a
 * second message taking back the first.
 */
export const DECLINE_UNDO_MS = 5_000

/**
 * A suggestion just declined, as it was held, for as long as Undo is offered. In this process's
 * memory only: a restart in those seconds costs the Undo, never the decision, which is kept.
 */
const undoable = new Map<string, { at: string; proposal: Proposal; until: number }>()
const MAX_UNDOABLE = 200

function keepForUndo(at: string, proposal: Proposal): void {
  const now = Date.now()
  for (const [id, one] of undoable) if (one.until < now) undoable.delete(id)
  undoable.delete(proposal.id)
  undoable.set(proposal.id, { at, proposal, until: now + DECLINE_UNDO_MS })
  while (undoable.size > MAX_UNDOABLE) undoable.delete(undoable.keys().next().value!)
}

/**
 * Take back a decline made moments ago: the suggestion, and every one of its group declined with
 * it, waits again exactly as it was held, and the decision is forgotten. Answers the ids put back,
 * or why not. After `DECLINE_UNDO_MS`, or a restart, it is too late: the decision stands and is
 * kept like any other.
 */
export function undoDecline(project: string, epic: string, id: string, now: number = Date.now()): { ok: true; ids: string[] } | { ok: false; why: string } {
  const at = key(project, epic)
  const trouble = storeTrouble(project, epic)
  if (trouble) return { ok: false, why: trouble }
  const me = undoable.get(id)
  if (!me || me.at !== at || me.until < now) return { ok: false, why: 'That decline can no longer be undone. It is kept with the declined suggestions.' }
  const group = me.proposal.group
  const back = [...undoable.values()].filter((one) => one.at === at && one.until >= now && (one.proposal.id === id || (group !== undefined && one.proposal.group === group)))
  const ids = back.map((one) => one.proposal.id)
  const held = pending.get(at) ?? []
  pending.set(at, [...held.filter((p) => !ids.includes(p.id)), ...back.map((one) => one.proposal)])
  /* The decision itself goes: the last outcome of each, which is the decline. */
  const list = outcomes.get(at) ?? []
  const last = new Map(ids.map((one) => [one, list.findLastIndex((o) => o.id === one && o.state === 'rejected')]))
  outcomes.set(at, list.filter((o, n) => last.get(o.id) !== n))
  for (const one of ids) undoable.delete(one)
  for (const listener of undoneListeners) {
    try {
      listener(project, epic, ids)
    } catch {
      /* As for a settled listener. */
    }
  }
  return { ok: true, ids }
}

type UndoneListener = (project: string, epic: string, ids: readonly string[]) => void
const undoneListeners = new Set<UndoneListener>()

/** Hear of a decline taken back (`tell.ts`: what was waiting to be said goes unsaid). The function returned stops. */
export function onDeclineUndone(listener: UndoneListener): () => void {
  undoneListeners.add(listener)
  return () => {
    undoneListeners.delete(listener)
  }
}

type SettledListener = (project: string, epic: string, outcome: Outcome) => void
const settledListeners = new Set<SettledListener>()

/** Hear of every suggestion answered, withdrawn or dropped (`tell.ts`'s follow-up digest). The function returned stops. */
export function onSettled(listener: SettledListener): () => void {
  settledListeners.add(listener)
  return () => {
    settledListeners.delete(listener)
  }
}

export function resetSettlement(): void {
  filers.clear()
  undoable.clear()
}
