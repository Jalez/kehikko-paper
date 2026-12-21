import { randomUUID } from 'node:crypto'
import { carry, relocate, standsIn, type Applied, type Proposal } from './latex/propose.ts'
import { resetStore, storeTrouble, pending, noteBeside, besideOf, measured, key } from './proposal-store.ts'
import { resetSettlement } from './settlement.ts'
export { storeTrouble, setAside, notShown, measured, pendingFor, proposalById, groupOf, type Settled, type Outcome, MAX_DECLINE_REASON, cleanReason, drop } from './proposal-store.ts'
export { outcomesFor, setDeclinedReason, noteUndone, declinedKept, rememberFiler, filerOf, outcomeById, settle, DECLINE_UNDO_MS, undoDecline, onDeclineUndone, onSettled } from './settlement.ts'
export { mintToken, findInProject, overlaps, reviseOne, reviseByFiler, ownership, withdraw } from './proposal-ownership.ts'


/**
 * File a suggestion.
 *
 * The bound is enforced here and refuses rather than evicting. Dropping the
 * oldest to make room would silently discard a suggestion a reader had not
 * answered yet, which is the one thing a queue must not do to somebody who is
 * still deciding; refusing tells the caller the truth, which is that nobody is
 * keeping up with it.
 */
export function keep(
  project: string,
  epic: string,
  proposal: Omit<Proposal, 'id' | 'at'>,
): { ok: true; proposal: Proposal } | { ok: false; why: string } {
  const at = key(project, epic)
  const trouble = storeTrouble(project, epic)
  if (trouble) return { ok: false, why: trouble }
  const held = pending.get(at) ?? []
  const filed: Proposal = { ...proposal, id: randomUUID(), at: Date.now() }
  pending.set(at, [...held, filed])
  return { ok: true, proposal: filed }
}

/** The author wrote (or changed) the reason beside a pending suggestion. Answers why it could not be kept, or null. */
export function setWhy(project: string, epic: string, id: string, why: string): string | null {
  const at = key(project, epic)
  const trouble = storeTrouble(project, epic)
  if (trouble) return trouble
  const held = pending.get(at)
  if (held) pending.set(at, held.map((p) => (p.id === id ? { ...p, why } : p)))
  return null
}

/**
 * Move every suggestion still waiting onto the file as it now is, after a write
 * this process made from one of them: by arithmetic where nothing it quotes was
 * touched, and by its own words where something was (`carry`).
 *
 * Nothing is dropped. Answers those this left out of date, so the page can say
 * which out loud rather than letting a suggestion go stale while somebody was
 * reading it.
 */
export function carryAll(project: string, epic: string, applied: Applied, hash: string): Proposal[] {
  const at = key(project, epic)
  const held = pending.get(at)
  if (!held?.length) return []
  const lost: Proposal[] = []
  const kept = held.map((proposal) => {
    const now = carry(proposal, applied, hash, besideOf(proposal))
    if (now.held && !proposal.held) lost.push(now)
    return now
  })
  pending.set(at, kept)
  return lost
}

/**
 * Measure every pending suggestion against the file as it is on disk NOW, and
 * say which ones no longer describe anything.
 *
 * ## The case `carryAll` cannot see
 *
 * `carryAll` runs after a write THIS process made, whose shape is known.
 * A file also changes when this process is not looking — the author saves a
 * chapter from a real editor, a merge lands, a branch is checked out — and
 * then every proposal on that file carries a hash the door will refuse. They
 * would sit in the list, drawn on the page, and each Accept would answer "the
 * file has changed since this page read it", correctly and forever. A
 * suggestion that can never be applied is not a decision anybody can make.
 *
 * ## Run on every READ of the list, so the list is always about the disk
 *
 * Not on a trigger from the page. The page polls the list every four seconds
 * anyway, and the invariant this buys is one sentence long: what
 * `/api/proposals` and `list_proposals` return is measured against the file as
 * it stands when they answer. A page that holds an older reading of the paper
 * knows it does — that is what `Paper.hashes` is for — and draws nothing from
 * the list until it has caught up, rather than the list being held back for
 * it. See `changed` in `use-paper.ts`.
 *
 * `current` is asked for a file's hash and source only when a proposal on
 * that file is stale, or has not been looked at by this process, so a list read
 * again costs no file reads at all; a file it answers `null` about — gone, unreadable, no longer named by
 * the paper — holds every proposal on it as `gone`, until it is back.
 *
 * Answers the ones that did not survive, with the file each was about, so the
 * caller can say so in words rather than letting a suggestion vanish from a
 * page while somebody was reading it.
 */
export function remeasure(
  project: string,
  epic: string,
  current: (file: string) => { hash: string; source: string } | null,
): { file: string; why: string }[] {
  const at = key(project, epic)
  const held = pending.get(at)
  if (!held?.length) return []
  const read = new Map<string, { hash: string; source: string } | null>()
  const kept: Proposal[] = []
  const lost: { file: string; why: string }[] = []
  let changed = false
  for (const proposal of held) {
    if (!read.has(proposal.file)) read.set(proposal.file, current(proposal.file))
    const file = read.get(proposal.file) ?? null
    if (file === null) {
      if (proposal.held !== 'gone') {
        changed = true
        lost.push({ file: proposal.file, why: `${proposal.file} is no longer a file this paper can read.` })
        kept.push({ ...proposal, held: 'gone', from: 0, to: 0, was_text: '' })
      } else kept.push(proposal)
      continue
    }
    /* A hash that fits says the place was measured against this text. One that is nowhere was not
       measured against any: its file may have been away, and be back just as it was. */
    if (file.hash === proposal.was && proposal.held !== 'gone') {
      /* The hash is this program's word that the place was measured, and versions before 2.25.1 gave it
         to places that were only moved. So once per process the passage itself
         is looked for where it is said to be. */
      if (proposal.held || !proposal.asked || besideOf(proposal)) {
        kept.push(proposal)
        continue
      }
      const bytes = Buffer.from(file.source, 'utf8')
      if (standsIn(proposal, bytes)) {
        noteBeside(proposal, bytes)
        kept.push(proposal)
        continue
      }
    }
    const again = relocate(proposal, file.source, file.hash, besideOf(proposal))
    measured(again, file.source)
    if (again.held === 'gone' && proposal.held === 'gone' && file.hash === proposal.was) {
      kept.push(proposal)
      continue
    }
    changed = true
    if (again.held && again.held !== proposal.held) {
      const since = file.hash === proposal.was ? `${proposal.file} was changed since it was suggested` : `${proposal.file} changed on disk`
      lost.push({
        file: proposal.file,
        why:
          again.held === 'changed'
            ? `${since} and part of the text it was about was rewritten.`
            : again.held === 'ambiguous'
              ? `${since} and the text it was about is now in the file more than once.`
              : `${since} and the text it was about is no longer there.`,
      })
    }
    kept.push(again)
  }
  if (changed) pending.set(at, kept)
  return lost
}

/**
 * What the suggestions that did not survive a change on disk are called, in a
 * sentence a person reads — the counterpart of `outOfDateBecause`, for the
 * change this process did not make.
 */
export function lostBecause(lost: readonly { file: string; why: string }[]): string {
  if (!lost.length) return ''
  if (lost.length === 1) return `One suggestion is out of date: ${lost[0]!.why}`
  const files = [...new Set(lost.map((one) => one.file))].join(', ')
  return `${lost.length} suggestions are out of date, because ${files} changed on disk and the text they were about `
    + 'was rewritten or is gone. They are listed, and can be cancelled.'
}

/**
 * Forget everything, which only a test has any business doing.
 *
 * Exported because the alternative is a test that reaches into the map, and a
 * test that reaches into a module's private state is a test that keeps passing
 * after the state stops being a map.
 */
export function forgetAllProposals(): void {
  resetStore(true)
  resetSettlement()
}

/**
 * Forget what this process holds in memory and nothing else: what a restart
 * does. The next question about a paper reads what was kept on the machine.
 */
export function restartProposals(): void {
  resetStore(false)
  resetSettlement()
}
