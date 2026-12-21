import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { type Proposal } from './latex/propose.ts'
import { epicsWithState } from './machine.ts'
import { SEP, storeTrouble, pending, key, heldFor, groupOf } from './proposal-store.ts'
import { outcomeById, settle } from './settlement.ts'


/** A secret the filer holds, and the hash that is all this process keeps of it. */
export function mintToken(): { token: string; hash: string } {
  const token = randomBytes(18).toString('base64url')
  return { token, hash: hashToken(token) }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function tokenMatches(proposal: Proposal, token: string): boolean {
  if (!token) return false
  const b = Buffer.from(hashToken(token), 'hex')
  return [proposal.tokenHash, ...(proposal.tokenHashes ?? [])].some((one) => {
    if (!one) return false
    const a = Buffer.from(one, 'hex')
    return a.length === b.length && timingSafeEqual(a, b)
  })
}

/** The suggestion with this id anywhere in one project, with the epic it is on. */
export function findInProject(project: string, id: string): { epic: string; proposal: Proposal } | null {
  for (const at of pending.keysFor(project)) {
    const epic = at.slice(project.length + SEP.length)
    const proposal = heldFor(project, epic).find((p) => p.id === id)
    if (proposal) return { epic, proposal }
  }
  return null
}

/**
 * Which pending suggestions on this file the range [from, to) touches, in
 * words an agent can act on. `window` is the span of the file the new
 * suggestion QUOTED, so a pending change that sits inside the quoted sentence
 * is named too even when the two narrowed ranges do not touch.
 */
export function overlaps(
  project: string,
  epic: string,
  probe: { file: string; from: number; to: number; window: { from: number; to: number }; find: string },
  windowOf: (p: Proposal) => { from: number; to: number } | null,
): { id: string; conflict: boolean }[] {
  const found: { id: string; conflict: boolean }[] = []
  for (const p of heldFor(project, epic)) {
    if (p.file !== probe.file) continue
    /* Two ranges intersect when each starts before the other ends; a pair of
       zero-width insertions at the same byte intersect too, since both want
       that one place. Touching ends (a.to === b.from) do not. */
    const touches =
      (p.from < probe.to && probe.from < p.to) || (p.from === p.to && probe.from === probe.to && p.from === probe.from) ||
      (p.from === p.to && p.from > probe.from && p.from < probe.to) ||
      (probe.from === probe.to && probe.from > p.from && probe.from < p.to)
    const quoted = windowOf(p)
    const sharesQuote =
      p.asked?.find === probe.find ||
      (quoted !== null && quoted.from < probe.window.to && probe.window.from < quoted.to)
    if (touches) found.push({ id: p.id, conflict: true })
    else if (sharesQuote) found.push({ id: p.id, conflict: false })
  }
  return found
}

/**
 * Update a pending suggestion its filer holds the token for. `next` is built
 * by the caller (it needs the file) and replaces the record, keeping id, `at`,
 * `group` and the token. Refuses, in words, unless pending and the token fits.
 */
export function reviseOne(
  project: string,
  epic: string,
  id: string,
  token: string,
  next: (current: Proposal) => Proposal | { refuse: string },
): { ok: true; proposal: Proposal } | { ok: false; why: string } {
  const gate = ownership(project, id, token)
  if ('why' in gate) return { ok: false, why: gate.why }
  const { proposal } = gate
  const made = next(proposal)
  if ('refuse' in made) return { ok: false, why: made.refuse }
  const kept: Proposal = {
    ...made,
    id: proposal.id,
    at: proposal.at,
    group: proposal.group,
    tokenHash: proposal.tokenHash,
    ...(proposal.tokenHashes ? { tokenHashes: proposal.tokenHashes } : {}),
    revisedAt: Date.now(),
    revisions: (proposal.revisions ?? 0) + 1,
  }
  const at = key(project, epic)
  pending.set(at, (pending.get(at) ?? []).map((p) => (p.id === id ? kept : p)))
  const { tokenHash: _hidden, tokenHashes: _others, ...shown } = kept
  return { ok: true, proposal: shown }
}

/**
 * The same filer says it again about words it already has a pending suggestion
 * on: that suggestion is revised in place rather than a second one filed. Keeps
 * the id, the place in the order, the group and every token it was handed out
 * under, and adds the new call's; answers the revised suggestion, or null when
 * `id` is not pending.
 */
export function reviseByFiler(
  project: string,
  epic: string,
  id: string,
  fields: Pick<Proposal, 'from' | 'to' | 'text' | 'was_text' | 'was' | 'why' | 'asked'>,
  newTokenHash: string,
): Proposal | null {
  const at = key(project, epic)
  const held = pending.get(at) ?? []
  const current = held.find((p) => p.id === id)
  if (!current || storeTrouble(project, epic)) return null
  const { held: _out, ...rest } = current
  const kept: Proposal = {
    ...rest,
    ...fields,
    tokenHashes: [...(current.tokenHashes ?? []), newTokenHash],
    revisedAt: Date.now(),
    revisions: (current.revisions ?? 0) + 1,
  }
  pending.set(at, held.map((p) => (p.id === id ? kept : p)))
  const { tokenHash: _a, tokenHashes: _b, ...shown } = kept
  return shown
}

/**
 * Why a token does not open a suggestion — or the suggestion it does.
 * Pending and token-matching are the only two things that let an agent touch one.
 */
export function ownership(
  project: string,
  id: string,
  token: string,
): { epic: string; proposal: Proposal } | { why: string } {
  const found = findInProject(project, id)
  if (!found) {
    const done = outcomeById(project, id)
    if (done) {
      const how =
        done.state === 'accepted'
          ? 'already accepted by the author'
          : done.state === 'rejected'
            ? `already declined by the author${done.declinedReason ? `, who said: ${JSON.stringify(done.declinedReason)}` : ''}`
            : done.state === 'withdrawn'
              ? 'already withdrawn'
              : done.supersededBy
                ? `set aside because the author accepted ${done.supersededBy}, a change to the same words`
                : 'dropped because the text it was about changed'
      return { why: `That suggestion was ${how}, so it can no longer be changed. File a new one if it still matters.` }
    }
    /* It may be among the ones that cannot be read: not "there is none". */
    for (const epic of epicsWithState(project)) {
      const trouble = storeTrouble(project, epic)
      if (trouble) return { why: `The suggestion named may be one that cannot be read. ${trouble}` }
    }
    return {
      why:
        'There is no pending suggestion with that id in this project. It may be on another project, or this server '
        + 'restarted and forgot it (list_proposals shows what is pending).',
    }
  }
  if (!tokenMatches(found.proposal, token)) {
    return {
      why:
        'That suggestion is not yours to change: the revision token does not match the one propose_edit returned '
        + 'for it. Only the agent that filed a suggestion can revise or withdraw it, and only while it is pending.',
    }
  }
  const trouble = storeTrouble(project, found.epic)
  if (trouble) return { why: trouble }
  return found
}

/**
 * Withdraw a pending suggestion its filer holds the token for. A suggestion in
 * a group is withdrawn WITH the group, because the rest of a move is not a
 * change anybody asked for. Answers every id withdrawn.
 */
export function withdraw(
  project: string,
  id: string,
  token: string,
): { ok: true; ids: string[]; epic: string } | { ok: false; why: string } {
  const gate = ownership(project, id, token)
  if ('why' in gate) return { ok: false, why: gate.why }
  const { epic, proposal } = gate
  const all = groupOf(project, epic, proposal)
  for (const one of all) settle(project, epic, one.id, 'withdrawn')
  return { ok: true, ids: all.map((p) => p.id), epic }
}
