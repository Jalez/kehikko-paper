import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { gitBlob, gitView, type GitView } from './git.ts'
import { grouping, hunkIds, hunksOf, type Hunk } from './latex/hunks.ts'
import { bytesOf } from './latex/edit.ts'
import type { Proposal } from './latex/propose.ts'
import { paperState, readJson, removeState, writeJson } from './machine.ts'
import { onProjectLeft } from './stale.ts'
import { MAIN, confine, hashOf, hashesOf, isEpic, paperRoot } from './store.ts'


/**
 * What is reviewable in a paper, computed from the state of its files.
 *
 * ## One computation, three inputs
 *
 *  - the BASELINE of a file: its text as the author last saw or accepted it;
 *  - the DISK: what the file holds now, whoever changed it;
 *  - the STAGED suggestions: edits an agent proposed and nobody applied
 *    (`proposals.ts`; they are drawn beside what this computes, with the same
 *    tag).
 *
 * A hunk where the disk differs from the baseline is a reviewable change,
 * whether an agent's file tools made it, another editor, `git checkout` or a
 * formatter: review is triggered by the state of the files, not by a call.
 *
 * ## The baseline, and where it comes from
 *
 * Where the paper is inside a git work tree and `main.tex` is tracked, the
 * baseline of a file is its content in the INDEX, or in HEAD when the index has
 * none. Accepting a change stages it; committing commits what was staged.
 * Everywhere else (no repository, git missing, the paper untracked or its
 * folder ignored) it is a snapshot kept on this machine, never in the project:
 * the first time a file is seen its current text is its baseline, so nothing
 * is ever flagged wholesale, and accepting moves the snapshot forward.
 *
 * ## The author's own typing is not a change to review
 *
 * A save from Paper's editor moves the baseline by the author's edit
 * operations only (`ownSave`). A pending change an agent made in the same file
 * is never carried along: the author's block that touches it leaves the
 * baseline there, so it stays reviewable and is marked adjusted.
 */

/** A file larger than this is not tracked: it is listed as such and never compared. */
export const MAX_TRACKED_BYTES = 4_000_000
/** The most files one paper tracks. */
export const MAX_TRACKED_FILES = 64
const MAX_ACCEPTED = 40
const MAX_REASONS = 400
const MAX_SEEN = 600
export const KEEP_TEXT = 4000
const KEEP_REASON_MS = 3 * 24 * 3600 * 1000
const DELETABLE = /\.(tex|bib|sty|cls|bst)$/

export interface Accepted {
  /** A number, newest highest, that a cancel names. */
  n: number
  id: string
  kind: 'disk' | 'staged' | 'new' | 'deleted'
  file: string
  /** The text before and after, bounded. */
  old: string
  new: string
  /** A little of what stood before and after the new text, so it can be found again. */
  before: string
  after: string
  why: string
  at: number
  /** Who accepted it: the author pressing, or Auto accept. */
  by: 'author' | 'auto'
  /** The author changed the text (or wrote the reason) before accepting. */
  adjusted?: boolean
  cancelled?: boolean
  committed?: boolean
  /** The agent that filed it, for a suggestion. */
  filer?: string
}

export interface State {
  version: 1
  auto: boolean
  /** Go to the next change after answering one. On unless the person turned it off. */
  jump: boolean
  autoSince: number
  reasons: Record<string, { why: string; at: number }>
  adjusted: Record<string, number>
  seen: Record<string, number>
  accepted: Accepted[]
  next: number
  snap: string[]
}

export interface Ctx {
  project: string
  epic: string
  /** The paper's root directory. */
  dir: string
  files: string[]
  hashes: Record<string, string>
}

export function ctxOf(project: string | null, epic: string): Ctx | null {
  if (!project || !isEpic(epic)) return null
  const dir = paperRoot(epic, project)
  const hashes = hashesOf(epic, project)
  if (!dir || !hashes) return null
  return { project, epic, dir, files: Object.keys(hashes), hashes }
}

export interface Review {
  mode: 'git' | 'snapshot'
  /** In words, what the baseline is: shown beside the count. */
  baseline: string
  /** Set while git is in the middle of a merge, rebase or the like: changes are shown, and answering them is refused. */
  readOnly: string | null
  changes: Proposal[]
  /** Files left out of the comparison, with why. */
  untracked: { file: string; why: string }[]
  auto: boolean
  jump: boolean
  /** The changes accepted lately that can still be cancelled, newest first. */
  accepted: Accepted[]
}

const BASELINE_GIT = 'compared with what is staged or committed in git'
const BASELINE_SNAPSHOT = 'compared with what you last accepted in Paper'

/* ----------------------------------------------------------------- state */

const states = new Map<string, State>()
const keyOf = (project: string, epic: string) => `${project}\0${epic}`
const stateFile = (project: string, epic: string) => join(paperState(project, epic), 'review.json')

function fresh(): State {
  return { version: 1, auto: false, jump: true, autoSince: 0, reasons: {}, adjusted: {}, seen: {}, accepted: [], next: 1, snap: [] }
}

export function stateOf(project: string, epic: string): State {
  const at = keyOf(project, epic)
  const had = states.get(at)
  if (had) return had
  const read = readJson<Partial<State>>(stateFile(project, epic))
  const made = fresh()
  if (read && typeof read === 'object') {
    if (typeof read.auto === 'boolean') made.auto = read.auto
    if (typeof read.jump === 'boolean') made.jump = read.jump
    if (typeof read.autoSince === 'number') made.autoSince = read.autoSince
    if (read.reasons && typeof read.reasons === 'object') made.reasons = read.reasons as State['reasons']
    if (read.adjusted && typeof read.adjusted === 'object') made.adjusted = read.adjusted as State['adjusted']
    if (read.seen && typeof read.seen === 'object') made.seen = read.seen as State['seen']
    if (Array.isArray(read.accepted)) made.accepted = read.accepted as Accepted[]
    if (typeof read.next === 'number') made.next = read.next
    if (Array.isArray(read.snap)) made.snap = read.snap.filter((one): one is string => typeof one === 'string')
  }
  states.set(at, made)
  return made
}

export function keepState(project: string, epic: string): void {
  const s = stateOf(project, epic)
  const entries = Object.entries(s.reasons)
  if (entries.length > MAX_REASONS) {
    s.reasons = Object.fromEntries(entries.sort((a, b) => b[1].at - a[1].at).slice(0, MAX_REASONS))
  }
  s.accepted = s.accepted.slice(-MAX_ACCEPTED)
  writeJson(stateFile(project, epic), s)
}

/** The auto-accept setting of a paper: remembered on the machine, per project and epic. */
export function autoOf(project: string, epic: string): boolean {
  return stateOf(project, epic).auto
}

/* -------------------------------------------------------------- snapshot */

const snapshots = new Map<string, Map<string, string>>()
const snapPath = (project: string, epic: string, file: string) =>
  join(paperState(project, epic), 'baseline', `${createHash('sha256').update(file).digest('hex').slice(0, 20)}.json`)

export function snapshotOf(project: string, epic: string, file: string): string | null {
  const at = keyOf(project, epic)
  let cache = snapshots.get(at)
  if (!cache) snapshots.set(at, (cache = new Map()))
  const had = cache.get(file)
  if (had !== undefined) return had
  const read = readJson<{ file?: string; text?: string }>(snapPath(project, epic, file))
  if (read && read.file === file && typeof read.text === 'string') {
    cache.set(file, read.text)
    return read.text
  }
  return null
}

export function keepSnapshot(project: string, epic: string, file: string, text: string): void {
  const at = keyOf(project, epic)
  let cache = snapshots.get(at)
  if (!cache) snapshots.set(at, (cache = new Map()))
  cache.set(file, text)
  writeJson(snapPath(project, epic, file), { file, text })
  const s = stateOf(project, epic)
  if (!s.snap.includes(file)) s.snap.push(file)
}

/** Drop the snapshots of files the paper no longer names. */
function pruneSnapshots(ctx: Ctx): void {
  const s = stateOf(ctx.project, ctx.epic)
  const names = new Set(ctx.files)
  const gone = s.snap.filter((one) => !names.has(one))
  if (!gone.length) return
  for (const file of gone) {
    removeState(snapPath(ctx.project, ctx.epic, file))
    snapshots.get(keyOf(ctx.project, ctx.epic))?.delete(file)
  }
  s.snap = s.snap.filter((one) => names.has(one))
}

/* --------------------------------------------------------------- compute */

export interface Part {
  file: string
  text: string
  hash: string
  /** The baseline in the same line endings as the file. */
  base: string
  crlf: boolean
  mode: string
  hunks: Hunk[]
  ids: string[]
}

export interface Computed {
  review: Review
  parts: Map<string, Part>
  view: GitView | null
  state: State
  /** Disk-kind changes by id, with the part and hunk they came from. */
  byId: Map<string, { part: Part; hunk: Hunk }>
  /** Changes whose id this paper had not seen before this computation. */
  fresh: Set<string>
}

export function readText(ctx: Ctx, file: string): { text: string; bytes: Buffer; mtime: number } | null {
  const path = confine(ctx.dir, file)
  if (!path) return null
  try {
    const found = statSync(path)
    if (!found.isFile() || found.size > MAX_TRACKED_BYTES) return null
    const bytes = readFileSync(path)
    return { text: bytes.toString('utf8'), bytes, mtime: found.mtimeMs }
  } catch {
    return null
  }
}

/** The baseline of the repository's view for one file, or null when there is none to claim. */
export function gitBase(ctx: Ctx, view: GitView, file: string): { text: string; mode: string } | null {
  if (view.unmerged.has(file)) return null
  const entry = view.index.get(file) ?? view.head.get(file)
  if (!entry) return null
  const text = gitBlob(ctx.dir, entry.sha)
  return text === null ? null : { text, mode: entry.mode }
}

/**
 * The repository's view when the paper is tracked in it. A repository whose
 * index and HEAD have nothing of this paper has nothing to compare with, and
 * the snapshot is the honest baseline there.
 */
export function trackedView(ctx: Ctx): GitView | null {
  const view = gitView(ctx.dir)
  return view && (view.index.has(MAIN) || view.head.has(MAIN)) ? view : null
}

const diffs = new Map<string, { hash: string; base: string; hunks: Hunk[]; ids: string[] }>()

/* The folder left (renamed, moved away, or now another project's): what is held under its path goes. Memory only: the state is filed by the project's id and is read again under the path it has now. */
onProjectLeft((project) => {
  const prefix = `${project}\0`
  for (const held of [states, snapshots, diffs]) for (const key of [...held.keys()]) if (key.startsWith(prefix)) held.delete(key)
})

export function compute(ctx: Ctx): Computed {
  const state = stateOf(ctx.project, ctx.epic)
  const view = trackedView(ctx)
  const fresh = new Set<string>()
  const mode: Review['mode'] = view ? 'git' : 'snapshot'
  const readOnly = view?.operation ? `Git is in the middle of ${view.operation} — finish it to review here.` : null
  const parts = new Map<string, Part>()
  const byId = new Map<string, { part: Part; hunk: Hunk }>()
  const changes: Proposal[] = []
  const untracked: Review['untracked'] = []
  const now = Date.now()
  const present = new Set<string>()

  const scan = { ctx, state, view, fresh, parts, byId, changes, untracked, now, present }
  compareFiles(scan)

  if (view) {
    for (const [file] of view.index) {
      if (!DELETABLE.test(file) || ctx.files.includes(file) || view.unmerged.has(file)) continue
      const path = confine(ctx.dir, file)
      if (!path || existsSync(path)) continue
      const id = `x-${createHash('sha256').update(file).digest('hex').slice(0, 12)}`
      if (!(id in state.seen)) fresh.add(id)
      const seenAt = state.seen[id] ?? now
      state.seen[id] = seenAt
      present.add(id)
      changes.push({
        id,
        file,
        from: 0,
        to: 0,
        text: '',
        was_text: '',
        was: '',
        why: state.reasons[id]?.why ?? '',
        by: 'a deleted file',
        at: seenAt,
        kind: 'deleted',
      })
    }
  }

  /* What is remembered about changes that are gone is kept for a while (an
     agent explaining after the author accepted), then forgotten. */
  for (const id of Object.keys(state.seen)) if (!present.has(id)) delete state.seen[id]
  const seenEntries = Object.entries(state.seen)
  if (seenEntries.length > MAX_SEEN) state.seen = Object.fromEntries(seenEntries.sort((a, b) => b[1] - a[1]).slice(0, MAX_SEEN))
  for (const [id, one] of Object.entries(state.reasons)) if (!present.has(id) && now - one.at > KEEP_REASON_MS) delete state.reasons[id]
  for (const id of Object.keys(state.adjusted)) if (!present.has(id)) delete state.adjusted[id]
  if (!view) pruneSnapshots(ctx)

  const review: Review = {
    mode,
    baseline: mode === 'git' ? BASELINE_GIT : BASELINE_SNAPSHOT,
    readOnly,
    changes,
    untracked,
    auto: state.auto,
    jump: state.jump,
    accepted: [...state.accepted].filter((one) => !one.cancelled).reverse().slice(0, 20),
  }
  return { review, parts, view, state, byId, fresh }
}

interface ReviewScan extends Omit<Computed, 'review'> {
  ctx: Ctx
  changes: Proposal[]
  untracked: Review['untracked']
  now: number
  present: Set<string>
}

function compareFiles(scan: ReviewScan) {
  const { ctx, state, view, fresh, changes, untracked, now, present } = scan
  let count = 0
  for (const file of ctx.files) {
    if (++count > MAX_TRACKED_FILES) {
      untracked.push({ file, why: `This paper has more than ${MAX_TRACKED_FILES} files; the rest are not compared.` })
      continue
    }
    const read = readText(ctx, file)
    if (!read) {
      untracked.push({
        file,
        why: `${file} is larger than ${Math.round(MAX_TRACKED_BYTES / 1024)} kB, so changes to it are not tracked for review.`,
      })
      continue
    }
    /* A file with git's conflict markers in it is not a change anybody can
       review: it is a conflict to resolve. It is left out until it is. */
    if (/^<{7} /m.test(read.text) && /^>{7} /m.test(read.text)) {
      untracked.push({ file, why: `${file} has conflict markers in it; resolve the conflict first.` })
      continue
    }
    const hash = hashOf(read.bytes)
    let baseText: string | null = null
    let fileMode = '100644'
    if (view) {
      const base = gitBase(ctx, view, file)
      if (base) {
        baseText = base.text
        fileMode = base.mode
      } else if (view.untracked.has(file)) {
        const id = `n-${createHash('sha256').update(file).digest('hex').slice(0, 12)}`
        if (!(id in state.seen)) fresh.add(id)
        const seenAt = state.seen[id] ?? Math.min(now, read.mtime)
        state.seen[id] = seenAt
        present.add(id)
        changes.push({
          id,
          file,
          from: 0,
          to: 0,
          text: '',
          was_text: '',
          was: hash,
          why: state.reasons[id]?.why ?? '',
          by: 'a new file',
          at: seenAt,
          kind: 'new',
          ...(state.adjusted[id] ? { adjusted: true } : {}),
        })
        continue
      } else continue
    } else {
      baseText = snapshotOf(ctx.project, ctx.epic, file)
      if (baseText === null) {
        keepSnapshot(ctx.project, ctx.epic, file, read.text)
        baseText = read.text
      }
    }
    compareText(scan, file, read, hash, baseText, fileMode)
  }
}

function compareText(scan: ReviewScan, file: string, read: NonNullable<ReturnType<typeof readText>>, hash: string, baseText: string, fileMode: string) {
  const { ctx, parts, byId, state, fresh, changes, now, present } = scan
  const crlf = read.text.includes('\r\n') && !baseText.includes('\r')
  const base = crlf ? baseText.replace(/\n/g, '\r\n') : baseText
  /* A poll that finds nothing moved costs a hash, not a diff. */
  const memo = `${keyOf(ctx.project, ctx.epic)}\0${file}`
  let cached = diffs.get(memo)
  if (!cached || cached.hash !== hash || cached.base !== base) {
    const found = hunksOf(base, read.text)
    cached = { hash, base, hunks: found, ids: hunkIds(file, base, found) }
    diffs.set(memo, cached)
    if (diffs.size > 400) diffs.delete(diffs.keys().next().value as string)
  }
  const { hunks, ids } = cached
  const part: Part = { file, text: read.text, hash, base, crlf, mode: fileMode, hunks, ids }
  parts.set(file, part)
  const times = ids.map((id) => {
    const had = state.seen[id]
    return had ?? Math.min(now, read.mtime)
  })
  const groups = grouping(read.text, hunks, times)
  const members = new Map<number, number>()
  const leader = new Map<number, string>()
  groups.forEach((g, i) => {
    members.set(g, (members.get(g) ?? 0) + 1)
    if (!leader.has(g)) leader.set(g, ids[i]!)
  })
  // byte offsets of each hunk in the file as it is
  const bytesAt = (index: number) => bytesOf(read.text.slice(0, index))
  hunks.forEach((hunk, i) => {
    const id = ids[i]!
    present.add(id)
    if (!(id in state.seen)) fresh.add(id)
    state.seen[id] = times[i]!
    byId.set(id, { part, hunk })
    const from = bytesAt(hunk.newFrom)
    const group = (members.get(groups[i]!) ?? 0) > 1 ? `h-${leader.get(groups[i]!)}` : undefined
    changes.push({
      id,
      file,
      from,
      to: from + bytesOf(hunk.newText),
      text: hunk.oldText,
      was_text: hunk.newText,
      was: hash,
      why: state.reasons[id]?.why ?? '',
      by: 'changed on disk',
      at: times[i]!,
      kind: 'disk',
      ...(group ? { group } : {}),
      ...(state.adjusted[id] ? { adjusted: true } : {}),
    })
  })
}

/** Forget what is held in memory: a restart, or a test. What is on the machine stays. */
export function restartReview(): void {
  diffs.clear()
  states.clear()
  snapshots.clear()
}

/** Forget everything of one paper, in memory and on the machine (tests). */
export function forgetReview(project: string, epic: string): void {
  states.delete(keyOf(project, epic))
  snapshots.delete(keyOf(project, epic))
  removeState(paperState(project, epic))
}
