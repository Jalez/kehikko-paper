import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

import { carry, passageOf, runsTogether, touchesPassage, type Check, type Proposal } from '../latex/propose.ts'
import { touched } from '../news.ts'
import { onProjectLeft } from '../stale.ts'
import { MAIN, confine, hashOf, paperAt, paperRoot, projectOf, shapeOf } from '../store.ts'
import { TIMEOUT_MS, buildDir, engines, firstError, goodInputs, isBuilding, judge, linked, missingOf, names, newJob, onBuilds, real, runAll, stop, unfetched, type Job } from './build.ts'
import { chooseEngine, namedEngine, needsBiber, runsFor, type Engine } from './engine.ts'
import { driverText, inFolders, linkedTree } from './tree.ts'
import { forgetVerdicts, inputsKey, inputsOf, known, remember, type Inputs, type Verdict } from './verdicts.ts'

/**
 * Whether the paper compiles with a suggestion in it, found out before the
 * person is asked to accept it (#90).
 *
 * ## In a scratch copy
 *
 * The paper's folder is mirrored with links into this module's build folder
 * (`check/<pid>/`, in the temporary directory), with the ONE file the
 * suggestion changes written there for real, and the engine runs on that.
 * Nothing is written to the paper's folder and no engine runs in it. The
 * folders above the paper, up to its project, are mirrored the same way, so
 * that `../../figures/plot.pdf` means in the copy what it means in the paper.
 * The engine, its arguments, its confinement, its time limit and how its
 * errors are read are the person's own compile's (`runAll`, `judge`).
 *
 * ## One at a time, and after the person's own
 *
 * One check runs at a time, whatever the number of papers. It is stopped when
 * the person asks for a compile (of any paper) and begun again after; it is
 * stopped for good when what it checks is no longer wanted: the paper's text
 * moved, the suggestion was answered or revised. A result whose paper moved
 * while it ran is thrown away.
 *
 * ## Named by content
 *
 * What is checked is a whole text of the paper, and it is remembered by that
 * (`verdicts.ts`): asking about an unchanged suggestion compiles nothing, and
 * neither does accepting one that was checked, cancelling it again, or a
 * suggestion that says what another one says. The paper as it is has usually
 * been compiled by the person already.
 *
 * ## Bounded
 *
 * A change to the text makes every suggestion a new text. So at most
 * `MAX_CHECKS` are made, and at most `BUDGET_MS` spent, for one text of the
 * paper; the rest say they are not checked yet, and are when the text is
 * another one. A check is begun only once things have held still (`settle`).
 *
 * ## Off until a server says so
 *
 * Reading the list of suggestions is what asks for checks, and a module that is
 * only imported (a test, a script) must not start engines. `serve.ts` and
 * `vite.config.ts` turn it on.
 */

/** How many suggestions are checked against one text of a paper. */
export const MAX_CHECKS = 12
/** How long the checks against one text of a paper may take together. */
export const BUDGET_MS = 120_000
/** How long nothing may have been asked before a check is begun: a few seconds, so that a run of saves or answers is one check of where they ended, not an engine run per step. */
const SETTLE_MS = 4000
/** What a paper's own text may come to, for a copy of it to be made and compiled. */
const MAX_COPY_BYTES = 12_000_000
const MAX_ERROR = 240
const MAX_LINKS = 3000

let on = false
let settle = SETTLE_MS

/** Check suggestions from now on. */
export function checksOn(options: { settle?: number } = {}): void {
  on = true
  settle = options.settle ?? SETTLE_MS
}

/** Whether anything is checked at all here. */
export function checksAreOn(): boolean {
  return on
}

/** One replacement of bytes in a file of the paper. */
export interface Splice {
  file: string
  from: number
  to: number
  text: string
}

/** A text of the paper to find out about: what differs from the files as they are. */
interface Asked {
  key: string
  changed: () => Map<string, Buffer> | null
  /** Asked whatever has been spent: there is one such text, and what is said of the others hangs on it. */
  must?: boolean
}

interface Desk {
  root: string
  project: string
  epic: string
  base: string
  asked: Asked[]
  spent: { count: number; ms: number }
}

const desks = new Map<string, Desk>()
let running: { root: string; key: string; job: Job; stopped: boolean } | null = null
let timer: ReturnType<typeof setTimeout> | null = null

/** A paper as it is, for naming texts of it. Null when there is nothing to check it with or it is too big; `why` in words that finish "Not checked: …". */
interface Standing {
  root: string
  files: readonly string[]
  hashes: Record<string, string>
  inputs: Inputs
  engines: Engine[]
  base: string
}

function standingOf(project: string, epic: string): Standing | { why: string; none?: boolean } | null {
  const root = paperRoot(epic, project)
  const shape = root ? shapeOf(epic, project) : null
  if (!root || !shape) return null
  const found = engines()
  if (!found.length) return { why: 'no LaTeX', none: true }
  const layout = paperAt(epic, project)?.layout
  const main = bytesAt(root, layout?.frame ?? MAIN)?.toString('utf8') ?? ''
  const chosen = chooseEngine(found, namedEngine(main), needsBiber(main))
  if (!chosen.ok) return { why: chosen.why }
  /* The one paper on the tree is named by its own folders, linked as the build links them, and not by every module's files beside them. */
  const inputs = inputsOf(layout && inFolders(layout) ? linkedTree(root, layout, join(buildDir(root), 'inputs')) : root)
  if (inputs === null) return { why: 'the paper’s folder holds too many files to copy.' }
  /* The paper's own files as they were just read. */
  Object.assign(inputs.texts, shape.hashes)
  return { root, files: shape.files, hashes: shape.hashes, inputs, engines: found, base: inputsKey(inputs, found) }
}

/** What the paper's text as it is now is called, for telling later what was found out about it. Null when it cannot be checked. */
export function textKey(project: string, epic: string): string | null {
  const at = standingOf(project, epic)
  return at && 'base' in at ? at.base : null
}

/** Whether a text compiles: what has been found out, or what the last PDF says of it. Null when nobody knows. */
export function verdictOf(root: string, key: string): Verdict | null {
  const found = known(key)
  if (found) return found
  return goodInputs(root) === key ? { ok: true, error: null, why: null, ms: 0 } : null
}

function bytesAt(root: string, file: string): Buffer | null {
  const path = confine(root, file)
  try {
    return path ? readFileSync(path) : null
  } catch {
    return null
  }
}

function spliced(bytes: Buffer, edits: readonly Splice[]): Buffer | null {
  let out = bytes
  let last = bytes.length
  /* From the end backwards, so a splice moves nothing still to come. */
  for (const one of [...edits].sort((a, b) => b.from - a.from || b.to - a.to)) {
    if (one.from < 0 || one.to < one.from || one.to > last) return null
    out = Buffer.concat([out.subarray(0, one.from), Buffer.from(one.text, 'utf8'), out.subarray(one.to)])
    last = one.from
  }
  return out
}

/* The hash of a file with a change in it, by the file's hash and the change: a list read again costs no splice. */
const splicedHashes = new Map<string, string | null>()

/** The text of the paper with these changes in it, as something to ask about. Null when they do not all apply. */
function withEdits(at: Standing, edits: readonly Splice[]): Asked | null {
  const byFile = new Map<string, Splice[]>()
  for (const one of edits) byFile.set(one.file, [...(byFile.get(one.file) ?? []), one])
  const texts = { ...at.inputs.texts }
  for (const [file, mine] of byFile) {
    const was = at.hashes[file]
    if (!was) return null
    const memo = createHash('sha256').update(JSON.stringify([was, mine.map((e) => [e.from, e.to, e.text])])).digest('hex')
    let hash = splicedHashes.get(memo)
    if (hash === undefined) {
      const bytes = bytesAt(at.root, file)
      if (!bytes || hashOf(bytes) !== was) return null
      const next = spliced(bytes, mine)
      hash = next ? hashOf(next) : null
      splicedHashes.set(memo, hash)
      if (splicedHashes.size > 1000) splicedHashes.delete(splicedHashes.keys().next().value!)
    }
    if (hash === null) return null
    texts[file] = hash
  }
  return {
    key: inputsKey({ texts, beside: at.inputs.beside }, at.engines),
    changed: () => {
      const out = new Map<string, Buffer>()
      for (const [file, mine] of byFile) {
        const bytes = bytesAt(at.root, file)
        const next = bytes && hashOf(bytes) === at.hashes[file] ? spliced(bytes, mine) : null
        if (!next) return null
        out.set(file, next)
      }
      return out
    },
  }
}

/** The suggestions that are answered together, each as the changes it makes. Held back ones, and changes already in the files, are not among them. */
export function unitsOf(proposals: readonly Proposal[], hashes: Readonly<Record<string, string>>): { ids: string[]; file: string; edits: Splice[] }[] {
  const staged = proposals.filter((p) => (p.kind ?? 'staged') === 'staged')
  const units = new Map<string, Proposal[]>()
  for (const p of staged) {
    const key = p.group ? `g:${p.group}` : `p:${p.id}`
    units.set(key, [...(units.get(key) ?? []), p])
  }
  return [...units.values()]
    .filter((members) => members.every((p) => !p.held && p.was === hashes[p.file]))
    .map((members) => ({ ids: members.map((p) => p.id), file: members[0]!.file, edits: members.map((p) => ({ file: p.file, from: p.from, to: p.to, text: p.text })) }))
}

/** What is known about the suggestions waiting on a paper, and about all of them accepted together. */
export interface Checked {
  by: Map<string, Check>
  /** Every suggestion that can be accepted, accepted together. Null with fewer than two. */
  together: Check | null
}

const NOT_YET = 'Not checked yet whether it compiles.'

/**
 * What is known of whether the paper compiles with each of these suggestions,
 * and asking for what is not.
 *
 * Never waits: what is not known is asked for, behind everything else, and the
 * next read says it. Null when checks are off (nothing is then said at all).
 *
 * @param proposals everything waiting, measured against the files as they are
 * @param sameWords whether two suggestions are about the same words, so that only one of them can be taken
 * @param also texts of the paper somebody else wants to know about, ahead of the rest (`took.ts`)
 */
export function checksFor(
  project: string,
  epic: string,
  proposals: readonly Proposal[],
  sameWords: (a: Proposal, b: Proposal) => boolean,
  also: (at: { root: string; base: string; hashes: Readonly<Record<string, string>> }) => { key: string; changed: Map<string, Buffer> }[] = () => [],
): Checked | null {
  if (!on) return null
  const at = standingOf(project, epic)
  if (!at) return null
  if (!('base' in at)) {
    drop(project, epic)
    const says = at.none ? 'Not checked (no LaTeX).' : `Not checked whether it compiles: ${at.why}`
    const check: Check = { state: 'none', says }
    const staged = proposals.filter((p) => (p.kind ?? 'staged') === 'staged' && !p.held)
    return { by: new Map(staged.map((p) => [p.id, check])), together: null }
  }
  const order = [...at.files]
  const units = unitsOf(proposals, at.hashes).sort((a, b) => order.indexOf(a.file) - order.indexOf(b.file) || a.edits[0]!.from - b.edits[0]!.from)
  const by = new Map<string, Check>()
  const asked: Asked[] = also({ root: at.root, base: at.base, hashes: at.hashes }).map(({ key, changed }) => ({ key, changed: () => changed, must: true }))
  const mine: { ids: string[]; one: Asked }[] = []
  for (const unit of units) {
    if (!at.files.includes(unit.file)) {
      const says = `Not checked whether it compiles: ${unit.file} is a file of another build of this paper, and what is compiled is main.tex with the files it pulls in.`
      for (const id of unit.ids) by.set(id, { state: 'none', says })
      continue
    }
    const one = withEdits(at, unit.edits)
    if (one) mine.push({ ids: unit.ids, one })
    else for (const id of unit.ids) by.set(id, { state: 'none', says: 'Not checked whether it compiles: it could not be laid over the file as it is.' })
  }
  /* All of them together, as Accept all takes them: in the list's order, of those about the same words the first,
     and none that an earlier one leaves out of date. */
  let all: Asked | null = null
  const taken: Proposal[] = []
  const done = new Set<string>()
  for (const p of proposals) {
    const unit = units.find((u) => u.ids.includes(p.id))
    if (!unit || done.has(unit.ids[0]!) || !at.files.includes(unit.file)) continue
    const members = proposals.filter((one) => unit.ids.includes(one.id))
    done.add(unit.ids[0]!)
    if (members.some((m) => taken.some((t) => sameWords(m, t)))) continue
    if (runsTogether(members.map((m) => ({ ...m, passage: passageOf(m) })))) continue
    if (!stillWhole(at, members, taken.filter((t) => t.file === unit.file))) continue
    taken.push(...members)
  }
  if (done.size > 1) {
    all = withEdits(at, taken.map((p) => ({ file: p.file, from: p.from, to: p.to, text: p.text })))
  }

  const wanted = (one: Asked) => verdictOf(at.root, one.key) === null
  const base: Asked = { key: at.base, changed: () => new Map(), must: true }
  /* The paper as it is, when somebody has to know: a suggestion that does not compile, and which of the two is why. */
  if (wanted(base) && [...mine.map((m) => m.one), ...(all ? [all] : [])].some((one) => verdictOf(at.root, one.key)?.ok === false)) asked.push(base)
  for (const { one } of mine) asked.push(one)
  if (all) asked.push(all)
  ask({ root: at.root, project, epic, base: at.base, asked: asked.filter((one, i) => wanted(one) && asked.findIndex((two) => two.key === one.key) === i) })

  const desk = desks.get(at.root)!
  const said = (one: Asked, what: string): Check => checkSaid(verdictOf(at.root, one.key), verdictOf(at.root, at.base), what, running?.key === one.key && !running.stopped, exhausted(desk))
  for (const { ids, one } of mine) {
    const check = said(one, ids.length > 1 ? 'these changes' : 'this change')
    for (const id of ids) by.set(id, check)
  }
  return { by, together: all ? said(all, 'all of them') : null }
}

/** Whether these could still be accepted, where they are, once those have been. */
function stillWhole(at: Standing, members: readonly Proposal[], taken: readonly Proposal[]): boolean {
  const before = taken.length ? bytesAt(at.root, taken[0]!.file) : null
  if (!before) return true
  const edits = taken.map((t) => ({ file: t.file, from: t.from, to: t.to, text: t.text }))
  const touched = members.filter((m) => touchesPassage(m, { edits, before }))
  if (!touched.length) return true
  const after = spliced(before, edits)
  return after !== null && touched.every((m) => !carry(m, { file: m.file, was: m.was, edits, before, after }, '').held)
}

/** What is known of one set of changes, as accepting them would make the paper. Null when nothing is. */
export function checkOf(project: string, epic: string, edits: readonly Splice[], what = 'this change'): Check | null {
  if (!on) return null
  const at = standingOf(project, epic)
  if (!at || !('base' in at) || edits.some((e) => !at.files.includes(e.file))) return null
  const one = withEdits(at, edits)
  const found = one ? verdictOf(at.root, one.key) : null
  return found ? checkSaid(found, verdictOf(at.root, at.base), what, false, false) : null
}

/** The words, from what was found with the change and without it. Pure. */
export function checkSaid(found: Verdict | null, base: Verdict | null, what: string, now: boolean, spent: boolean): Check {
  if (!found) {
    if (now) return { state: 'checking', says: 'Checking whether it compiles…' }
    if (spent) return { state: 'later', says: `${NOT_YET} Too much is waiting, or the paper takes long to compile: more is checked once some of it is answered.` }
    return { state: 'later', says: NOT_YET }
  }
  if (found.ok === null) return { state: 'none', says: `Not checked whether it compiles: ${found.why ?? 'it could not be told.'}` }
  if (found.ok) return base?.ok === false ? { state: 'fixes', says: `The paper does not compile now. With ${what} it does.` } : { state: 'ok', says: 'Compiles.' }
  if (!base) return { state: 'later', says: `${NOT_YET} With ${what} it does not; whether it does without is being checked.` }
  const first = short(found.error)
  if (base.ok === null) return { state: 'already', first, says: `With ${what} the paper does not compile (${first}). Whether it did without could not be told.` }
  if (base.ok === false) return { state: 'already', first: short(base.error), says: `The paper already does not compile, with or without ${what}. First error as it is: ${sentence(base.error)}` }
  return { state: 'breaks', first, says: `The paper compiles now and would not with ${what}. First error: ${sentence(found.error)}` }
}

const sentence = (error: string | null): string => short(error).replace(/([^.!?…])$/, '$1.')

/**
 * The errors LaTeX words itself, as an agent is told them: with no name in them
 * but LaTeX's own.
 *
 * A suggestion is a program that runs before anybody has accepted it, and an
 * error can be made to say what the engine can read: any file of the project
 * (`\errmessage`). The person is shown the whole of it, as of their own
 * compile; a caller of the MCP door, which hands out the paper's own files and
 * no others, is not handed the rest of the project through this.
 */
const OWN_WORDS: readonly [RegExp, string][] = [
  [/^Undefined control sequence/, 'Undefined control sequence.'],
  [/^Missing \$ inserted/, 'Missing $ inserted.'],
  [/^Missing \{ inserted/, 'Missing { inserted.'],
  [/^Missing \} inserted/, 'Missing } inserted.'],
  [/^Missing \S{1,12} inserted/, 'Something missing was inserted.'],
  [/^Extra \}/, 'Extra }, or forgotten $.'],
  [/^Extra alignment tab/, 'Extra alignment tab.'],
  [/^Misplaced /, 'Something is misplaced.'],
  [/^Too many \}'s/, "Too many }'s."],
  [/^Paragraph ended before /, 'A paragraph ended before a command was complete: a brace may be missing.'],
  [/^File ended while scanning /, 'The file ended inside a command: a brace may be missing.'],
  [/^Double (?:super|sub)script/, 'Double superscript or subscript.'],
  [/missing \\item/, 'A list without \\item.'],
  [/^LaTeX Error: \\begin\{/, '\\begin and \\end do not match.'],
  [/^LaTeX Error: Environment /, 'An environment is not defined.'],
  [/^(?:! ?)?LaTeX Error: File /, 'A file it names was not found.'],
  [/^LaTeX Error: Not in outer par mode/, 'Not in outer par mode.'],
  [/^LaTeX Error: Can be used only in preamble/, 'Can be used only in the preamble.'],
  [/^Emergency stop/, 'Emergency stop.'],
]

/** The first error as an agent is told it: LaTeX's own words, or where it is and that the person sees the rest. */
export function errorForAgent(first: string): string {
  const [, where = '', message = ''] = /^((?:[\w./-]{1,200}\.tex(?:, line \d{1,6})?: |line \d{1,6}: )?)([\s\S]*)$/.exec(first) ?? []
  return `${where}${OWN_WORDS.find(([one]) => one.test(message))?.[1] ?? 'an error the person sees in full.'}`
}

/** The engine's words as one line of plain text. */
function short(error: string | null): string {
  // eslint-disable-next-line no-control-regex
  const line = (error ?? 'the engine named none').replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim()
  return line.length > MAX_ERROR ? `${line.slice(0, MAX_ERROR - 1)}…` : line
}

/* ------------------------------------------------------------- the queue */

function ask(next: Omit<Desk, 'spent'>): void {
  const was = desks.get(next.root)
  desks.set(next.root, { ...next, spent: was && was.base === next.base ? was.spent : { count: 0, ms: 0 } })
  /* What is being checked is no longer what anybody wants to know. */
  if (running && running.root === next.root && !next.asked.some((one) => one.key === running!.key)) halt()
  if (next.asked.length) soon()
}

function drop(project: string, epic: string): void {
  const root = paperRoot(epic, project)
  if (!root) return
  desks.delete(root)
  if (running?.root === root) halt()
}

function halt(): void {
  if (!running) return
  running.stopped = true
  running.job.generation += 1
  stop(running.job.child)
}

const exhausted = (desk: Desk): boolean => desk.spent.count >= MAX_CHECKS || desk.spent.ms >= BUDGET_MS

function soon(after = settle): void {
  if (!on) return
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    void pump()
  }, after)
  timer.unref?.()
}

onBuilds(() => {
  if (isBuilding()) halt()
  else if ([...desks.values()].some((desk) => desk.asked.length)) soon()
})

async function pump(): Promise<void> {
  if (!on || running || isBuilding()) return
  for (const desk of desks.values()) {
    desk.asked = desk.asked.filter((one) => verdictOf(desk.root, one.key) === null)
    const one = exhausted(desk) ? desk.asked.find((a) => a.must) : desk.asked[0]
    if (!one) continue
    const started = Date.now()
    const mine = { root: desk.root, key: one.key, job: newJob(), stopped: false }
    running = mine
    touched()
    let verdict: Verdict | null = null
    try {
      verdict = await tried(desk, one, mine.job, () => mine.stopped)
    } catch (error) {
      verdict = { ok: null, error: null, why: `a copy of the paper could not be made: ${(error as Error).message}`, ms: 0 }
    }
    running = null
    const now = desks.get(desk.root)
    /* Stopped on the way costs a little of the same budget, or a paper that is compiled again and again would be checked for ever. */
    if (now && now.base === desk.base) {
      now.spent.ms += Date.now() - started
      if (verdict) now.spent.count += 1
      /* The paper is another text than this was asked of: whoever reads it next asks again. */
      else if (!mine.stopped) desks.delete(desk.root)
    }
    if (verdict) remember(one.key, verdict)
    touched()
    /* Things are already still: the next one at once, unless something asked or stopped this one meanwhile. */
    if (!timer) soon(verdict ? 0 : settle)
    return
  }
}

/** Compile one text of a paper in a scratch copy. Null when it was stopped, or the paper moved meanwhile. */
async function tried(desk: Desk, one: Asked, job: Job, stopped: () => boolean): Promise<Verdict | null> {
  const started = Date.now()
  const { root, project, epic } = desk
  const before = standingOf(project, epic)
  const changed = before && 'base' in before && before.base === desk.base ? one.changed() : null
  if (!before || !('base' in before) || !changed) return null
  const layout = paperAt(epic, project)?.layout
  const frame = layout?.frame ?? MAIN
  const source = (changed.get(frame) ?? bytesAt(root, frame))?.toString('utf8') ?? ''
  const chosen = chooseEngine(before.engines, namedEngine(source), needsBiber(source))
  const none = (why: string): Verdict => ({ ok: null, error: null, why, ms: Date.now() - started })
  if (!chosen.ok) return none(chosen.why)
  const bytes = before.files.reduce((sum, file) => sum + ((changed.get(file) ?? bytesAt(root, file))?.length ?? 0), 0)
  if (bytes > MAX_COPY_BYTES) return none('the paper is too big to copy.')

  const all = join(buildDir(root), 'check')
  sweep(all)
  const dir = join(all, String(process.pid))
  const work = join(dir, 'work')
  try {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(work, { recursive: true })
    for (const file of before.files) if (dirname(file) !== '.') mkdirSync(join(work, dirname(file)), { recursive: true })
    const copy = copied(root, project, join(dir, 'tree'), changed)
    /* The one paper on the tree: its driver beside the copy's folders, as the build writes it (`compile/tree.ts`). */
    if (layout && inFolders(layout)) writeFileSync(join(copy, MAIN), driverText(layout), { flag: 'wx' })
    const went = await runAll(runsFor(chosen.engine, MAIN, work), copy, chosen.engine, started, job, stopped, { root, project, biber: needsBiber(source) })
    if (went === 'superseded' || stopped()) return null
    if ('error' in went) return none(`${chosen.engine.name} could not be started: ${went.error}`)
    const after = standingOf(project, epic)
    if (!after || !('base' in after) || after.base !== desk.base) return null
    if (went.timedOut) return none(`it did not finish in ${Math.round(TIMEOUT_MS / 1000)} seconds.`)
    const { ok, problems } = judge({ engine: chosen.engine, went, work, root, at: real(copy) ?? copy, files: before.files })
    if (!ok && unfetched(went.output)) return none('a LaTeX package it needs could not be fetched.')
    return { ok, error: ok ? null : firstError(problems), why: null, ms: Date.now() - started, missing: ok ? [] : missingOf(went.output, root) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The scratch folders of servers that are gone. */
function sweep(all: string): void {
  for (const name of names(all)) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) continue
    try {
      process.kill(Number(name), 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') rmSync(join(all, name), { recursive: true, force: true })
    }
  }
}

/**
 * The paper's folder in `tree`, as links, with these files as real files of
 * their own; answers where in `tree` it is.
 *
 * Every file written here is NEW (`wx`), in a folder that is really in `tree`:
 * a link to the person's file is never opened for writing, whatever went
 * wrong before.
 */
export function copied(root: string, project: string | null, tree: string, changed: ReadonlyMap<string, Buffer>): string {
  mkdirSync(tree, { recursive: true })
  const top = project ? (real(project) ?? projectOf(project)) : null
  const up = top && root.startsWith(`${top}/`) ? relative(top, root).split('/') : []
  let from = top && up.length ? top : root
  let at = tree
  for (const part of up) {
    for (const name of names(from).slice(0, MAX_LINKS)) if (!name.startsWith('.') && name !== part) symlinkSync(join(from, name), join(at, name))
    from = join(from, part)
    at = join(at, part)
    mkdirSync(at)
  }
  const folders = new Set<string>()
  for (const file of changed.keys()) for (let dir = dirname(file); dir !== '.'; dir = dirname(dir)) folders.add(dir)
  linked(root, at, folders, new Set(changed.keys()))
  const home = realpathSync(tree)
  for (const [file, bytes] of changed) {
    const to = join(at, file)
    const dir = realpathSync(dirname(to))
    if (dir !== home && !dir.startsWith(`${home}/`)) throw new Error(`${file} is not in the copy`)
    writeFileSync(to, bytes, { flag: 'wx' })
  }
  return at
}

/** Stop checking: the server is stopping. */
export function stopChecks(): void {
  on = false
  halt()
  if (timer) clearTimeout(timer)
  timer = null
}

/* The folder left (renamed, moved away, or now another project's): its checks are stopped and forgotten. */
onProjectLeft((project) => {
  for (const [root, desk] of [...desks]) {
    if (desk.project !== project && root !== project && !root.startsWith(`${project}/`)) continue
    desks.delete(root)
    if (running?.root === root) halt()
  }
})

/** For tests: nothing is running, wanted or known, and checks are off. */
export async function forgetChecks(): Promise<void> {
  stopChecks()
  desks.clear()
  splicedHashes.clear()
  while (running) await new Promise((done) => setTimeout(done, 5))
  forgetVerdicts()
}

/** For tests: whether a check is running now, and of which text. */
export function checking(): string | null {
  return running?.key ?? null
}
