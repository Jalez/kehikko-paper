import { createHash } from 'node:crypto'

import { LIMITS } from 'kehikot-module-protocol'
import {
  proposalDigester,
  type Proposal as Shared,
  type ProposalDigester,
  type ProposalDigesterOptions,
  type ProposalStatus,
} from 'kehikot-module-protocol/proposals'
import { askHost } from 'kehikot-module-protocol/serve'

import { ID } from './manifest.ts'
import { DECLINE_UNDO_MS, filerOf, onDeclineUndone, onSettled, outcomesFor, pendingFor, type Outcome } from './proposals.ts'
import { sectionAt, sectionsOf } from './src/lib/sections.ts'
import { readPaper } from './store.ts'

/**
 * Telling the agent session that filed suggestions what the person made of
 * them (`messages.notify`, under `agents:message`).
 *
 * A DECLINE is said at once (2.26.1): what was declined — the file, the
 * section, a short excerpt of the passage and of what was proposed — and the
 * person's reason when one was given, as soon as the few seconds in which the
 * page offers Undo are over (`DECLINE_UNDO_MS`), so that an Undo never needs a
 * second message to take the first back. Declines in one burst go in one
 * message. A reason written afterwards follows, once.
 *
 * What was ACCEPTED is said ONCE, when the person has answered every
 * suggestion that session has open on a file and nothing more was decided for
 * 30 s — the protocol's follow-up digest (`proposalDigester`, 2.75.0), not one
 * message per decision. A decline is no longer in that digest: it was said.
 *
 * A courtesy, never the record: the decision and its reason are kept with the
 * suggestion's outcome and read by `list_proposals` whatever happens here. A
 * session whose call came without a place token, a host that is older or
 * absent, a refusal, a restart inside the quiet while — each is silence, and
 * the agent still reads it there.
 */
export type Teller = (project: string, token: string, body: string) => void

const viaHost: Teller = (project, token, body) => {
  void askHost('messages.notify', { token, body, kind: 'report' }, { module: ID, project }).catch(() => {})
}

let teller: Teller = viaHost

/** The tests put a recorder here; `null` puts the host back. */
export function setTeller(next: Teller | null): void {
  teller = next ?? viaHost
}

/*
 * The digester knows a filer by `by.session`. Paper knows a filer by the place
 * token its `propose_edit` call came with (`filerOf`), so the session here is a
 * hash of that token, and the token itself is looked up again only to send. In
 * memory only, like `filerOf`: a token speaks for a running session.
 */
const tokens = new Map<string, string>()
const MAX_TOKENS = 500

function sessionOf(token: string): string {
  const session = createHash('sha256').update(token).digest('hex').slice(0, 32)
  tokens.delete(session)
  tokens.set(session, token)
  while (tokens.size > MAX_TOKENS) tokens.delete(tokens.keys().next().value!)
  return session
}

/* The digester's "project" is one paper: a project and an epic. */
const placeOf = (project: string, epic: string): string => JSON.stringify([project, epic])
const fromPlace = (place: string): [string, string] => JSON.parse(place) as [string, string]

/** A suggestion as the protocol's proposal model says it: only what the digest reads is meaningful. */
function shared(
  one: { id: string; file: string; why: string; was_text: string; replace: string; at: number },
  status: ProposalStatus,
  token: string,
  extra: Partial<Shared> = {},
): Shared {
  return {
    id: one.id,
    file: one.file,
    scope: 'range',
    find: one.was_text,
    replace: one.replace,
    baseHash: '',
    why: one.why,
    by: { kind: 'agent', name: 'agent', session: sessionOf(token) },
    createdAt: one.at,
    status,
    ...extra,
  }
}

/**
 * The id a suggestion goes by in the digest. A group is answered as ONE
 * decision (`groupOf`), so its members share one id per answer: the digest,
 * which keeps one proposal per id, counts the group once and quotes its reason
 * once, instead of once per member. Per answer, so a group whose members were
 * answered differently still says each answer.
 */
const digestIdOf = (outcome: Outcome, status: ProposalStatus): string => (outcome.group ? `g:${outcome.group}:${status}` : outcome.id)

function sharedOutcome(outcome: Outcome, token: string): Shared {
  if (outcome.state === 'accepted') {
    return shared(outcome, 'accepted', token, { id: digestIdOf(outcome, 'accepted'), acceptedAs: outcome.editedByAuthor ? 'edited' : 'as-proposed' })
  }
  /* Declined (said at once, by `declines` below), withdrawn by the filer, or dropped with the passage it
     was about: none for the digest to say — but no longer open, so a digest waiting on it may go. */
  return shared(outcome, 'withdrawn', token, { id: digestIdOf(outcome, 'withdrawn') })
}

type Timers = Pick<ProposalDigesterOptions, 'setTimer' | 'clearTimer' | 'quietMs'>

/* A waiting digest never keeps the process alive by itself. */
const unrefTimer = (run: () => void, ms: number): unknown => {
  const timer = setTimeout(run, ms)
  timer.unref?.()
  return timer
}

function makeDigester(timers: Timers = {}): ProposalDigester {
  return proposalDigester({
    setTimer: unrefTimer,
    ...timers,
    open(place, file) {
      const [project, epic] = fromPlace(place)
      const open: Shared[] = []
      for (const one of pendingFor(project, epic)) {
        if (one.file !== file) continue
        const token = filerOf(one.id)
        if (token) open.push(shared({ ...one, replace: one.asked?.replace ?? one.text }, 'pending', token))
      }
      return open
    },
    send({ project: place, by, text }) {
      const token = by.session ? tokens.get(by.session) : undefined
      if (!token) return
      teller(fromPlace(place)[0], token, text.slice(0, LIMITS.MESSAGE_BODY))
    },
  })
}

let digester = makeDigester()

/*
 * Declines, said at once.
 *
 * One decision is a suggestion, or the whole group it was filed in (`groupOf`): said once, with
 * the passage of its first member and how many there were. The decisions a filer gets in one burst
 * wait together until nothing more was declined for `DECLINE_UNDO_MS` — the time the page offers
 * Undo — and are then one message. What is said is read from the outcomes when it is sent, so a
 * reason given in those seconds is in it; one given later is a follow-up of its own, once.
 */
interface Decision {
  project: string
  epic: string
  /** The outcome ids it is made of. */
  ids: string[]
  section: string | null
}
interface Burst {
  token: string
  project: string
  decisions: Map<string, Decision>
  timer: unknown
}
/** Waiting to be said, by filer and paper. */
const bursts = new Map<string, Burst>()
/** What was said of a decision, by its key: the token it went to, where it was, and the reason it said. */
const said = new Map<string, { token: string; project: string; epic: string; id: string; section: string | null; reason: string }>()
const MAX_SAID = 500

let timers: Timers = {}
const setTimer = (run: () => void, ms: number): unknown => (timers.setTimer ?? unrefTimer)(run, ms)
const clearTimer = (timer: unknown): void => (timers.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>)))(timer)

const decisionOf = (project: string, epic: string, outcome: Pick<Outcome, 'id' | 'group'>): string =>
  JSON.stringify([project, epic, outcome.group ? `g:${outcome.group}` : outcome.id])

/** The section a place in a file is in, by its title, or null. Asked once per decision; a paper that cannot be read is none. */
function sectionOf(project: string, epic: string, file: string, from: number | undefined): string | null {
  if (typeof from !== 'number') return null
  try {
    const paper = readPaper(epic, project)
    return paper ? (sectionAt(sectionsOf(paper), file, from)?.title ?? null) : null
  } catch {
    return null
  }
}

const oneLine = (text: string, most: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > most ? `${flat.slice(0, most - 1).trimEnd()}…` : flat
}
/** Text an agent or a person wrote, as data: a JSON string on one line. */
const quoted = (text: string, most: number): string => JSON.stringify(oneLine(text, most))
const EXCERPT = 80
const REASON = 300

/** Where a decision was and what it was: `main.tex, § Background: "tpyo" → "typo"`, and how many when a group. */
function whatOf(first: Outcome, count: number, section: string | null): string {
  const where = `${first.file}${section ? `, § ${section}` : ''}`
  const more = count > 1 ? ` (and ${count - 1} more in the same group)` : ''
  return `${where}: ${quoted(first.find ?? first.was_text, EXCERPT)} → ${quoted(first.replace, EXCERPT)}${more}`
}
const reasonOf = (first: Outcome): string => (first.declinedReason ? `Reason: ${quoted(first.declinedReason, REASON)}.` : 'No reason was given.')

/**
 * The message for the decisions of one burst, or '' when every one was taken back. Each says its
 * file, section, passage, proposed words, id and the reason; list_proposals keeps them all.
 */
export function declinedNews(decisions: readonly { first: Outcome; count: number; section: string | null }[]): string {
  if (!decisions.length) return ''
  if (decisions.length === 1) {
    const [{ first, count, section }] = decisions as [{ first: Outcome; count: number; section: string | null }]
    return `The person declined your proposed change (${first.id}) to ${whatOf(first, count, section)}. ${reasonOf(first)} Do not propose it again as it was.`
  }
  const lines = decisions.map(({ first, count, section }) => `- (${first.id}) ${whatOf(first, count, section)}. ${reasonOf(first)}`)
  return [`The person declined ${decisions.length} of your proposed changes:`, ...lines, 'Do not propose them again as they were. list_proposals keeps each with its reason.'].join('\n')
}

/** The follow-up for a reason given after the decision was said. */
export function reasonNews(first: Outcome, count: number, section: string | null): string {
  return `The person gave a reason for declining your proposed change (${first.id}) to ${whatOf(first, count, section)}: ${quoted(first.declinedReason ?? '', REASON)}.`
}

function sendBurst(key: string): void {
  const burst = bursts.get(key)
  if (!burst) return
  bursts.delete(key)
  const out: { first: Outcome; count: number; section: string | null }[] = []
  for (const [dkey, one] of burst.decisions) {
    /* Read now: the reason as it stands, and none of a decline that was taken back. */
    const kept = outcomesFor(one.project, one.epic).filter((o) => one.ids.includes(o.id) && o.state === 'rejected')
    const first = kept.at(-1)
    if (!first) continue
    out.push({ first, count: kept.length, section: one.section })
    said.delete(dkey)
    said.set(dkey, { token: burst.token, project: one.project, epic: one.epic, id: first.id, section: one.section, reason: first.declinedReason ?? '' })
    while (said.size > MAX_SAID) said.delete(said.keys().next().value!)
  }
  const text = declinedNews(out)
  if (text) teller(burst.project, burst.token, text.slice(0, LIMITS.MESSAGE_BODY))
}

/** A suggestion was declined: its filer hears of it once the seconds for Undo are over. */
function declined(project: string, epic: string, outcome: Outcome, token: string): void {
  const key = JSON.stringify([token, project, epic])
  let burst = bursts.get(key)
  if (!burst) bursts.set(key, (burst = { token, project, decisions: new Map(), timer: null }))
  const dkey = decisionOf(project, epic, outcome)
  const decision = burst.decisions.get(dkey)
  if (decision) {
    if (!decision.ids.includes(outcome.id)) decision.ids.push(outcome.id)
  } else {
    burst.decisions.set(dkey, { project, epic, ids: [outcome.id], section: sectionOf(project, epic, outcome.file, outcome.from) })
  }
  if (burst.timer) clearTimer(burst.timer)
  burst.timer = setTimer(() => sendBurst(key), DECLINE_UNDO_MS)
}

/* Taken back in time: not said. A burst left with nothing waits for nothing. */
onDeclineUndone((project, epic, ids) => {
  for (const [key, burst] of bursts) {
    for (const [dkey, one] of burst.decisions) {
      if (one.project !== project || one.epic !== epic) continue
      one.ids = one.ids.filter((id) => !ids.includes(id))
      if (!one.ids.length) burst.decisions.delete(dkey)
    }
    if (!burst.decisions.size) {
      if (burst.timer) clearTimer(burst.timer)
      bursts.delete(key)
    }
  }
})

/** The tests put fake timers here; with nothing, the real ones and the protocol's quiet while. */
export function resetDigester(next?: Timers): void {
  digester.stop()
  stopDeclines()
  said.clear()
  timers = next ?? {}
  digester = makeDigester(next)
}

function stopDeclines(): void {
  for (const burst of bursts.values()) if (burst.timer) clearTimer(burst.timer)
  bursts.clear()
}

/** The module is stopping: what is still waiting is dropped (`list_proposals` keeps it). */
export function stopDigester(): void {
  digester.stop()
  stopDeclines()
}

/** A suggestion was answered, withdrawn or dropped: its filer hears of it — a decline at once, the rest in the digest. */
export function digestSettled(project: string, epic: string, outcome: Outcome): void {
  const token = filerOf(outcome.id)
  if (!token) return
  if (outcome.state === 'rejected') declined(project, epic, outcome, token)
  digester.settled(placeOf(project, epic), sharedOutcome(outcome, token))
}

/**
 * A reason written after the decision. While the decline still waits to be said it is simply in
 * what is said; once said, it follows in a message of its own — once per decision (a group's
 * members are one), and again only if the reason is changed to another.
 */
export function reasonsGiven(project: string, epic: string, changed: readonly Outcome[]): void {
  const done = new Set<string>()
  for (const one of changed) {
    if (one.state !== 'rejected' || !one.declinedReason) continue
    const dkey = decisionOf(project, epic, one)
    if (done.has(dkey)) continue
    done.add(dkey)
    if ([...bursts.values()].some((burst) => burst.decisions.has(dkey))) continue
    const was = said.get(dkey)
    if (!was || was.reason === one.declinedReason) continue
    was.reason = one.declinedReason
    const mates = changed.filter((o) => decisionOf(project, epic, o) === dkey)
    const first = mates.find((o) => o.id === was.id) ?? mates[0]!
    teller(project, was.token, reasonNews(first, mates.length, was.section).slice(0, LIMITS.MESSAGE_BODY))
  }
}

onSettled(digestSettled)
