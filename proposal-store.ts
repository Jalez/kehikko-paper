import { passageOf, restOf, restIn, type Proposal, type Rest } from './latex/propose.ts'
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
export const SEP = '\0'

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

export const pending = {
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

export function besideOf(p: Proposal): Rest | undefined {
  const had = beside.get(p.id)
  return had && had.find === p.asked?.find ? had.rest : undefined
}

/** A suggestion has just been measured against this text, and its quote is in it once. */
export function measured(p: Proposal, source: string): void {
  if (p.asked && !p.held) beside.set(p.id, { find: p.asked.find, rest: restIn(source, p.asked.find) })
}

export function key(project: string, epic: string): string {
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
export function heldFor(project: string, epic: string): Proposal[] {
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
export const outcomes = {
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

export function note(project: string, epic: string, one: Proposal, state: Settled, extra: Partial<Outcome> = {}): void {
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

/** The same as `measured`, off the place it is at: its quote may be in the text more than once. */
export function noteBeside(p: Proposal, bytes: Buffer): void {
  const at = p.held || !p.asked ? null : passageOf(p)
  if (at) beside.set(p.id, { find: p.asked!.find, rest: restOf(bytes, at.from, at.to) })
}

export function resetStore(removeFiles: boolean): void {
  if (removeFiles) {
    for (const at of new Set([...memory.keys(), ...memoryOutcomes.keys(), ...loaded])) removeState(fileOf(at))
  }
  memory.clear()
  memoryOutcomes.clear()
  loaded.clear()
  aside.clear()
  beside.clear()
}
