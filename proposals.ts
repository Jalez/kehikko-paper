import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

import { carry, passageOf, relocate, restIn, restOf, standsIn, type Applied, type Proposal, type Rest } from './latex/propose.ts'
import { epicsWithState, paperState, readKept, removeState, writeJson } from './machine.ts'
import { join } from 'node:path'
import { onProjectLeft } from './stale.ts'

/**
 * The suggestions nobody has answered yet, and the argument for where they
 * live.
 *
 * ## Revised: kept on this machine, and still in memory while running
 *
 * The argument below was written when losing every pending suggestion on a
 * restart looked cheap. It was not — a module that updates itself restarts, and
 * an agent's work vanished under the person reading it — so what is held in
 * memory is also written, atomically, to the machine's module-state folder
 * (`machine.ts`) and read back on the first question about a paper. The reasons
 * it is still not in the project (it would travel in git) stand; the one for
 * memory-only (no durable record of a suggestion measured against a file nobody
 * can identify) is answered by measuring it again against whatever the file is
 * (`remeasure`). What follows is kept for the first two options it weighed.
 *
 * ## In this process's memory, and not on the disk
 *
 * There were three places a pending proposal could live and the choice is not
 * cosmetic, so it is written down here rather than left to be inferred from an
 * import.
 *
 *  - **In the page.** Impossible, and worth saying why rather than dismissing:
 *    an agent proposes over `/mcp`, which is a request to the SERVER. A page
 *    holding the pending list would never learn about a proposal at all unless
 *    the server held it first, so this is not an option, it is a
 *    misunderstanding of which process the proposer talks to.
 *  - **In a file, beside the paper.** `<project>/.kehikot/paper/<epic>/` is
 *    already this module's folder, so a `proposals.json` there is one line of
 *    code. It is refused for two reasons, and the first is decisive: whether
 *    that folder is committed is a per-project setting in the host, so on a
 *    project that commits it, a half-considered suggestion an agent made and
 *    nobody accepted lands in the author's git history as part of the paper.
 *    The second is that `doors.ts` says, in as many words, that the program
 *    this was extracted from had "a SQLite work queue" and that its absence is
 *    the point of the extraction rather than an unfinished part of it. A
 *    `proposals.json` is that queue with a different file extension.
 *  - **In this process, for as long as it runs.** Which is what this is.
 *
 * ## What that costs, stated rather than hidden
 *
 * Restart the server and every pending suggestion is gone. Nothing was written
 * and nothing was destroyed — the paper is exactly as it was, which is the
 * whole promise of a proposal — but an agent's work has to be done again, and
 * there is no record that it existed. That is the same lifetime the write
 * ticket has, for the same reason `TICKET` gives: a thing written down outlives
 * the process that minted it, and a proposal that outlived this one would be a
 * suggestion measured against a version of a file nobody can now identify.
 *
 * It also means two servers on two ports over the same project each hold their
 * own, and neither can see the other's. That is already true of the ticket and
 * it is the honest consequence of not having a shared store: what it CANNOT do
 * is let two of them disagree about the paper, because the paper is on the disk
 * and every apply re-reads it and checks its hash.
 *
 * ## Keyed by project and epic together
 *
 * Never by epic alone. Epic slugs are short and hand-picked — `thesis`,
 * `bridge`, `wire` — so a second project on this machine plausibly has the same
 * one, and a proposal filed under a bare slug would be offered to the wrong
 * paper. This is the same reasoning `api.ts` gives for keeping the project
 * beside every request.
 */
const SEP = '\0'

/**
 * The same map, kept on the machine as well (see `machine.ts`).
 *
 * The argument above was written when a restart wiping every pending
 * suggestion looked like a cheap price. It was not: a module that updates
 * itself restarts, and an agent's work vanished under the person reading it.
 * So what is held is also written, atomically, beside the other state this
 * module keeps for a paper, and read back the first time a paper is asked
 * about. Only the HASH of a revision token is ever written, so an agent keeps
 * its token across a restart and the file proves nothing to a reader of it.
 * What no longer matches the paper is not dropped on the way back: it is
 * measured again like any other and shown as out of date (`remeasure`).
 *
 * Nor is what cannot be READ. Only a missing file is an empty one; half a file,
 * one in a form a newer Paper writes, one that may not be opened is said
 * (`storeTrouble`) and left exactly as it is, and while it is so nothing is
 * filed or answered, since the next save would be written over it. A record in
 * it that is not a suggestion as this version knows one is carried along
 * (`aside`) and written back as it was.
 */
const memory = new Map<string, Proposal[]>()
const memoryOutcomes = new Map<string, Outcome[]>()
const loaded = new Set<string>()
const SEP_RE = /\0/
/** What the file holds that this version has no use for, written back as it was: fields, and records that are not suggestions as it knows them. */
const aside = new Map<string, { fields: Record<string, unknown>; pending: unknown[]; outcomes: unknown[] }>()

/** The form of `suggestions.json` this program reads and writes. Fields are added to a record without changing it. */
const STORE_VERSION = 1

/* The folder left (renamed, moved away, or now another project's): what is held under its path goes. Memory only: the file is filed by the project's id and is read again under the path it has now. */
onProjectLeft((project) => {
  const prefix = `${project}${SEP}`
  for (const held of [memory, memoryOutcomes]) for (const key of [...held.keys()]) if (key.startsWith(prefix)) held.delete(key)
  for (const key of [...loaded]) if (key.startsWith(prefix)) loaded.delete(key)
  for (const key of [...aside.keys()]) if (key.startsWith(prefix)) aside.delete(key)
})

function fileOf(at: string): string {
  const [project, epic] = at.split(SEP_RE) as [string, string]
  return join(paperState(project, epic), 'suggestions.json')
}

type Stored = { version: number; pending: unknown[]; outcomes?: unknown[] }

/** The file as it is now: what it holds, that there is none, or why it cannot be read. Only a missing file is an empty one. */
function look(at: string): { at: 'missing' } | { at: 'unreadable'; why: string } | { at: 'read'; kept: Stored } {
  const found = readKept(fileOf(at))
  if (found.at !== 'read') return found
  const kept = found.value as Partial<Stored> | null
  if (!kept || typeof kept !== 'object' || Array.isArray(kept)) return { at: 'unreadable', why: 'it does not hold suggestions' }
  if (kept.version !== STORE_VERSION) {
    const newer = typeof kept.version === 'number' && kept.version > STORE_VERSION
    return {
      at: 'unreadable',
      why: newer
        ? `a newer version of Paper wrote it (form ${kept.version}, and this one reads form ${STORE_VERSION}): update Paper`
        : `it does not say it is in form ${STORE_VERSION}, the one this version of Paper reads`,
    }
  }
  if (!Array.isArray(kept.pending) || (kept.outcomes !== undefined && !Array.isArray(kept.outcomes))) {
    return { at: 'unreadable', why: 'it does not hold a list of suggestions' }
  }
  return { at: 'read', kept: kept as Stored }
}

const isProposal = (p: unknown): p is Proposal => {
  const one = p as Partial<Proposal> | null
  return Boolean(one) && typeof one === 'object' && typeof one?.id === 'string' && typeof one.file === 'string' && typeof one.text === 'string'
}
const isOutcome = (o: unknown): o is Outcome => Boolean(o) && typeof o === 'object' && typeof (o as Outcome).id === 'string'

function load(at: string): void {
  if (loaded.has(at)) return
  const found = look(at)
  /* Not loaded, so asked again next time: a file that was put right is read without a restart. */
  if (found.at === 'unreadable') return
  loaded.add(at)
  if (found.at === 'missing') return
  const { pending: every, outcomes: became = [], ...fields } = found.kept
  const list = every.filter(isProposal)
  if (list.length) memory.set(at, list)
  const known = became.filter(isOutcome)
  if (known.length) memoryOutcomes.set(at, known.slice(-MAX_OUTCOMES))
  aside.set(at, { fields, pending: every.filter((p) => !isProposal(p)), outcomes: became.filter((o) => !isOutcome(o)) })
}

function save(at: string): void {
  const path = fileOf(at)
  /* Never over what cannot be read, also when it became so after it was loaded: what is held here stays in memory. */
  if (look(at).at === 'unreadable') return
  const other = aside.get(at)
  const pendingNow = [...(memory.get(at) ?? []), ...(other?.pending ?? [])]
  const outcomesNow = [...(memoryOutcomes.get(at) ?? []), ...(other?.outcomes ?? [])]
  if (!pendingNow.length && !outcomesNow.length) {
    removeState(path)
    return
  }
  writeJson(path, { ...other?.fields, version: STORE_VERSION, pending: pendingNow, outcomes: outcomesNow })
}

/**
 * Why the suggestions of a paper cannot be read or kept just now, in words for
 * a person and an agent alike; null when they can.
 *
 * Asked of the disk each time. While it answers, nothing is filed, revised,
 * withdrawn or answered: each of those would end in a file this process cannot
 * read being replaced by what little it knows (#90).
 */
export function storeTrouble(project: string, epic: string): string | null {
  const found = look(key(project, epic))
  if (found.at !== 'unreadable') return null
  return `The suggestions kept on this machine for this paper cannot be read: ${found.why}. Nothing is suggested or answered here until they can be. They are left as they are in ${fileOf(key(project, epic))}`
}

/** How many of a paper's kept suggestions are not ones this version can show. They are kept as they are. */
export function setAside(project: string, epic: string): number {
  load(key(project, epic))
  return aside.get(key(project, epic))?.pending.length ?? 0
}

/** What a reader of the list is told of what is not in it: the whole file, or some of it. */
export function notShown(project: string, epic: string): string | null {
  const trouble = storeTrouble(project, epic)
  if (trouble) return trouble
  const n = setAside(project, epic)
  return n ? `${n === 1 ? 'One suggestion' : `${n} suggestions`} kept here cannot be shown by this version of Paper. ${n === 1 ? 'It is' : 'They are'} kept as ${n === 1 ? 'it is' : 'they are'}.` : null
}

const pending = {
  get(at: string): Proposal[] | undefined {
    load(at)
    return memory.get(at)
  },
  set(at: string, list: Proposal[]): void {
    load(at)
    if (!loaded.has(at)) return
    memory.set(at, list)
    save(at)
  },
  delete(at: string): void {
    load(at)
    if (!loaded.has(at)) return
    memory.delete(at)
    save(at)
  },
  /** The keys of one project, in memory and on the machine. */
  keysFor(project: string): string[] {
    const found = new Set<string>()
    for (const epic of epicsWithState(project)) found.add(`${project}${SEP}${epic}`)
    for (const at of memory.keys()) if (at.startsWith(`${project}${SEP}`)) found.add(at)
    return [...found]
  },
}

/**
 * What stood beside each quote when it was last found whole (`Rest`): the only
 * way to tell a quote that always ended inside a word from one whose word has
 * grown. In this process's memory, like everything about a measurement; after a
 * restart it is read off the file again where the file is still the one that
 * was measured, and otherwise a quote is expected to be of whole words.
 */
const beside = new Map<string, { find: string; rest: Rest }>()

function besideOf(p: Proposal): Rest | undefined {
  const had = beside.get(p.id)
  return had && had.find === p.asked?.find ? had.rest : undefined
}

/** A suggestion has just been measured against this text, and its quote is in it once. */
export function measured(p: Proposal, source: string): void {
  if (p.asked && !p.held) beside.set(p.id, { find: p.asked.find, rest: restIn(source, p.asked.find) })
}

function key(project: string, epic: string): string {
  /* A NUL between them, because it cannot occur in either half. A slash or a
     colon can, and a separator that can appear inside a component is a key
     where two different pairs collide. */
  return `${project}${SEP}${epic}`
}

/** Everything pending for one paper, oldest first, so the page draws them in order. */
export function pendingFor(project: string, epic: string): Proposal[] {
  /* The token's hash is stripped HERE, so that nothing which reads the list —
     the page's poll, `list_proposals`, a response body — can carry it. It is
     the one proof a filer has, and it is never shown. */
  return heldFor(project, epic).map(({ tokenHash: _kept, tokenHashes: _more, ...rest }) => rest)
}

/** The raw records, token hash included. Server-side checks only; never put the result in a response. */
function heldFor(project: string, epic: string): Proposal[] {
  return [...(pending.get(key(project, epic)) ?? [])].sort((a, b) => a.at - b.at)
}

/** One proposal by id, or null. The id is this process's and means nothing elsewhere. */
export function proposalById(project: string, epic: string, id: string): Proposal | null {
  return pendingFor(project, epic).find((p) => p.id === id) ?? null
}

/** Every pending suggestion that shares a group with `proposal`, itself included; just itself when it has none. */
export function groupOf(project: string, epic: string, proposal: Proposal): Proposal[] {
  if (!proposal.group) return [proposal]
  return pendingFor(project, epic).filter((p) => p.group === proposal.group)
}

/** What happened to a suggestion that is no longer pending. */
export type Settled = 'accepted' | 'rejected' | 'withdrawn' | 'dropped'

export interface Outcome {
  id: string
  file: string
  state: Settled
  at: number
  why: string
  /** What the agent asked for, kept as it was filed. */
  was_text: string
  replace: string
  /** The author changed the text before accepting; `final` is what was written. */
  editedByAuthor?: boolean
  final?: string
  /** How many times the filer revised it before it was answered. */
  revisions?: number
  /** The group it was filed in, so a reason given later reaches every member. */
  group?: string
  /**
   * A declined (`rejected`) suggestion only: the person's reason, plain text of
   * at most `MAX_DECLINE_REASON` characters, who gave the decision and when.
   * The reason may be added or changed after the decision; `reasonAt` says when.
   */
  declinedReason?: string
  declinedBy?: 'author'
  declinedAt?: number
  reasonAt?: number
  /**
   * A `dropped` suggestion only: the id of the change the person accepted over the same words (#70).
   * Set aside by that decision, not declined: nobody said no to this one.
   */
  supersededBy?: string
  /** An accepted suggestion only: when the person took it back because the paper did not compile after it (`took.ts`). */
  undoneAt?: number
  /** Where it was in its file when it was answered (bytes), so the page can go back to the passage. */
  from?: number
  /** The whole passage the filer quoted, as `replace` is the whole of what it proposed: a pair a person can read. */
  find?: string
}

/** How long a reason for declining may be. */
export const MAX_DECLINE_REASON = 1000

/**
 * A reason as it is kept: plain text, line breaks kept, other control
 * characters dropped, trimmed. Null when it is too long or not text; '' is no
 * reason.
 */
export function cleanReason(value: unknown): string | null {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim()
  return text.length > MAX_DECLINE_REASON ? null : text
}

/** Recent outcomes per paper, newest last, bounded: the agent's "what became of mine". */
const MAX_OUTCOMES = 40
const outcomes = {
  get(at: string): Outcome[] | undefined {
    load(at)
    return memoryOutcomes.get(at)
  },
  set(at: string, list: Outcome[]): void {
    load(at)
    if (!loaded.has(at)) return
    memoryOutcomes.set(at, list)
    save(at)
  },
}

function note(project: string, epic: string, one: Proposal, state: Settled, extra: Partial<Outcome> = {}): void {
  const at = key(project, epic)
  const list = outcomes.get(at) ?? []
  list.push({
    id: one.id,
    file: one.file,
    state,
    at: Date.now(),
    why: one.why,
    was_text: one.was_text,
    replace: one.asked?.replace ?? one.text,
    from: one.from,
    ...(one.asked ? { find: one.asked.find } : {}),
    ...(one.revisions ? { revisions: one.revisions } : {}),
    ...(one.group ? { group: one.group } : {}),
    ...(state === 'rejected' ? { declinedBy: 'author' as const, declinedAt: Date.now() } : {}),
    ...extra,
  })
  outcomes.set(at, list.slice(-MAX_OUTCOMES))
}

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

/** Forget one, whether it was accepted, rejected or refused. */
export function drop(project: string, epic: string, id: string): void {
  const at = key(project, epic)
  beside.delete(id)
  const held = pending.get(at)
  if (!held) return
  const left = held.filter((p) => p.id !== id)
  if (left.length) pending.set(at, left)
  else pending.delete(at)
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

/** The same as `measured`, off the place it is at: its quote may be in the text more than once. */
function noteBeside(p: Proposal, bytes: Buffer): void {
  const at = p.held || !p.asked ? null : passageOf(p)
  if (at) beside.set(p.id, { find: p.asked!.find, rest: restOf(bytes, at.from, at.to) })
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
  for (const at of new Set([...memory.keys(), ...memoryOutcomes.keys(), ...loaded])) removeState(fileOf(at))
  memory.clear()
  memoryOutcomes.clear()
  loaded.clear()
  aside.clear()
  filers.clear()
  beside.clear()
  undoable.clear()
}

/**
 * Forget what this process holds in memory and nothing else: what a restart
 * does. The next question about a paper reads what was kept on the machine.
 */
export function restartProposals(): void {
  memory.clear()
  memoryOutcomes.clear()
  loaded.clear()
  aside.clear()
  filers.clear()
  beside.clear()
  undoable.clear()
}
