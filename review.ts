import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { gitBlob, stageFile, stageText, unstageFile } from './git.ts'
import { accept as applyHunks, hunkIds, hunksOf, ownSave, type Hunk } from './latex/hunks.ts'
import { bytesOf } from './latex/edit.ts'
import type { Proposal } from './latex/propose.ts'
import { confine, hashOf, writeRange, writeRanges } from './store.ts'
import { KEEP_TEXT, type Accepted, type State, type Ctx, type Review, stateOf, keepState, snapshotOf, keepSnapshot, type Part, type Computed, readText, gitBase, trackedView, compute } from './review-diff.ts'
export { MAX_TRACKED_BYTES, MAX_TRACKED_FILES, type Accepted, type Ctx, ctxOf, type Review, autoOf, restartReview, forgetReview } from './review-diff.ts'


/** The group of a change, itself included. */
function membersOf(changes: readonly Proposal[], one: Proposal): Proposal[] {
  return one.group ? changes.filter((c) => c.group === one.group) : [one]
}

function record(ctx: Ctx, s: State, part: Part | null, change: Proposal, hunk: Hunk | null, by: 'author' | 'auto'): void {
  const text = part?.text ?? ''
  s.accepted.push({
    n: s.next++,
    id: change.id,
    kind: change.kind === 'disk' || change.kind === 'new' || change.kind === 'deleted' ? change.kind : 'disk',
    file: change.file,
    old: (hunk?.oldText ?? '').slice(0, KEEP_TEXT),
    new: (hunk?.newText ?? '').slice(0, KEEP_TEXT),
    before: hunk ? text.slice(Math.max(0, hunk.newFrom - 40), hunk.newFrom) : '',
    after: hunk ? text.slice(hunk.newTo, hunk.newTo + 40) : '',
    why: change.why,
    at: Date.now(),
    by,
    ...(change.adjusted ? { adjusted: true } : {}),
  })
}

/** Write the baseline of one file forward. */
function setBase(ctx: Ctx, c: Computed, part: Part, text: string): boolean {
  const out = part.crlf ? text.replace(/\r\n/g, '\n') : text
  if (c.view) return stageText(ctx.dir, c.view, part.file, out, part.mode)
  keepSnapshot(ctx.project, ctx.epic, part.file, out)
  return true
}

/**
 * Accept these changes (already a whole group): the baseline moves forward
 * over each hunk, in git by staging. Returns how many.
 */
function acceptMembers(ctx: Ctx, c: Computed, members: readonly Proposal[], by: 'author' | 'auto'): { ok: true; count: number } | { ok: false; why: string } {
  const perFile = new Map<string, { part: Part; hunks: Hunk[] }>()
  for (const one of members) {
    if (one.kind === 'new') {
      if (!c.view || !stageFile(ctx.dir, c.view, one.file)) return { ok: false, why: `git would not add ${one.file}.` }
      record(ctx, c.state, null, one, null, by)
      continue
    }
    if (one.kind === 'deleted') {
      if (!c.view || !unstageFile(ctx.dir, c.view, one.file)) return { ok: false, why: `git would not stage the deletion of ${one.file}.` }
      record(ctx, c.state, null, one, null, by)
      continue
    }
    const found = c.byId.get(one.id)
    if (!found) return { ok: false, why: 'That change is no longer there.' }
    const at = perFile.get(one.file) ?? { part: found.part, hunks: [] }
    at.hunks.push(found.hunk)
    perFile.set(one.file, at)
    record(ctx, c.state, found.part, one, found.hunk, by)
  }
  for (const { part, hunks } of perFile.values()) {
    if (!setBase(ctx, c, part, applyHunks(part.base, hunks))) return { ok: false, why: `${part.file} could not be staged.` }
  }
  keepState(ctx.project, ctx.epic)
  return { ok: true, count: members.length }
}

/**
 * Compute what is reviewable now. Under Auto accept, changes first seen after
 * it was turned on are accepted as they are found (the baseline moves; nothing
 * is written to the paper) and listed in `accepted`.
 */
export function reviewOf(ctx: Ctx): Review {
  const c = compute(ctx)
  const s = c.state
  if (s.auto && c.fresh.size && !c.review.readOnly) {
    const incoming = c.review.changes.filter((one) => c.fresh.has(one.id) && one.kind === 'disk')
    /* Only what ARRIVED: a group-mate that was already waiting is left for a person. */
    if (incoming.length) {
      const done = acceptMembers(ctx, c, incoming, 'auto')
      if (done.ok) return compute(ctx).review
    }
  }
  keepState(ctx.project, ctx.epic)
  return c.review
}

/** Whether this paper's baseline is git's (the index, else HEAD) rather than a snapshot kept on the machine. */
export function isGitBacked(ctx: Ctx): boolean {
  return trackedView(ctx) !== null
}

/** Accept one change and its group. The author's act. */
export function acceptChange(ctx: Ctx, id: string): { ok: true; count: number } | { ok: false; why: string } {
  const c = compute(ctx)
  const one = c.review.changes.find((m) => m.id === id)
  if (!one) return { ok: false, why: 'There is no change by that name waiting here.' }
  if (c.review.readOnly) return { ok: false, why: c.review.readOnly }
  return acceptMembers(ctx, c, membersOf(c.review.changes, one), 'author')
}

/**
 * Cancel one change and its group: the baseline text goes back into the file
 * (one atomic write per file). A new file is deleted only when `confirmed`; a
 * deleted file is written back from its baseline.
 */
export function cancelChange(ctx: Ctx, id: string, confirmed = false): { ok: true; count: number } | { ok: false; why: string; needsConfirm?: boolean } {
  const c = compute(ctx)
  const one = c.review.changes.find((m) => m.id === id)
  if (!one) return { ok: false, why: 'There is no change by that name waiting here.' }
  if (c.review.readOnly) return { ok: false, why: c.review.readOnly }
  const members = membersOf(c.review.changes, one)
  if (one.kind === 'new') {
    if (!confirmed) return { ok: false, needsConfirm: true, why: `Cancelling deletes ${one.file} from the paper. Confirm to delete it.` }
    const path = confine(ctx.dir, one.file)
    if (!path) return { ok: false, why: 'That file is not inside this paper.' }
    try {
      unlinkSync(path)
    } catch (error) {
      return { ok: false, why: `${one.file} could not be deleted: ${(error as Error).message}` }
    }
    return { ok: true, count: 1 }
  }
  if (one.kind === 'deleted') {
    if (!c.view) return { ok: false, why: 'There is no baseline to restore it from.' }
    const entry = c.view.index.get(one.file)
    const text = entry ? gitBlob(ctx.dir, entry.sha) : null
    const path = confine(ctx.dir, one.file)
    if (text === null || !path) return { ok: false, why: `${one.file} could not be read from git.` }
    try {
      mkdirSync(dirname(path), { recursive: true })
      const scratch = `${path}.${process.pid}.tmp`
      writeFileSync(scratch, text)
      renameSync(scratch, path)
    } catch (error) {
      return { ok: false, why: `${one.file} could not be restored: ${(error as Error).message}` }
    }
    return { ok: true, count: 1 }
  }
  const byFile = new Map<string, { part: Part; hunks: Hunk[] }>()
  for (const m of members) {
    const found = c.byId.get(m.id)
    if (!found) return { ok: false, why: 'That change is no longer there.' }
    const at = byFile.get(m.file) ?? { part: found.part, hunks: [] }
    at.hunks.push(found.hunk)
    byFile.set(m.file, at)
  }
  for (const { part, hunks } of byFile.values()) {
    const edits = hunks.map((h) => {
      const from = bytesOf(part.text.slice(0, h.newFrom))
      return { from, to: from + bytesOf(h.newText), text: h.oldText }
    })
    const done = writeRanges(ctx.epic, { file: part.file, was: part.hash, edits }, ctx.project)
    if (!done.ok) return { ok: false, why: done.why }
  }
  /* The change is not forgotten as "seen": what vanishes is simply gone. */
  return { ok: true, count: members.length }
}

/** Attach (or replace) the reason of a change the paper is holding on disk. False when there is no such change. */
export function explain(ctx: Ctx, id: string, why: string): boolean {
  const c = compute(ctx)
  if (!c.review.changes.some((m) => m.id === id)) return false
  const s = c.state
  s.reasons[id] = { why, at: Date.now() }
  keepState(ctx.project, ctx.epic)
  return true
}

/** Jump to the next change after a decision: the person's setting, remembered like Auto accept. */
export function jumpOf(project: string, epic: string): boolean {
  return stateOf(project, epic).jump
}

export function setJump(ctx: Ctx, on: boolean): void {
  stateOf(ctx.project, ctx.epic).jump = on
  keepState(ctx.project, ctx.epic)
}

/** Turn Auto accept on or off. What is already waiting when it is turned on is left for a person. */
export function setAuto(ctx: Ctx, on: boolean): void {
  const c = compute(ctx)
  c.state.auto = on
  c.state.autoSince = Date.now()
  keepState(ctx.project, ctx.epic)
}

/**
 * Something wrote `file`: `before` is what it held, `after` what it holds.
 * Moves the baseline by that edit only — see `ownSave` — and, for an accepted
 * suggestion (`staged`), records it.
 */
export function afterWrite(
  ctx: Ctx,
  file: string,
  before: string,
  after: string,
  staged?: readonly { id: string; why: string; filer: string; old: string; new: string; by: 'author' | 'auto'; adjusted?: boolean }[],
): void {
  const s = stateOf(ctx.project, ctx.epic)
  const view = trackedView(ctx)
  /* Mid-merge or mid-rebase Paper stages nothing, whoever wrote. */
  if (view?.operation) {
    for (const one of staged ?? []) void one
    return
  }
  let baseText: string | null
  let mode = '100644'
  if (view) {
    const base = gitBase(ctx, view, file)
    baseText = base ? base.text : null
    if (base) mode = base.mode
  } else {
    baseText = snapshotOf(ctx.project, ctx.epic, file)
    if (baseText === null) baseText = before
  }
  if (baseText !== null) {
    const crlf = before.includes('\r\n') && !baseText.includes('\r')
    const base = crlf ? baseText.replace(/\n/g, '\r\n') : baseText
    const result = ownSave(base, before, after)
    if (result.touched.length) {
      const hunks = hunksOf(base, before)
      const ids = hunkIds(file, base, hunks)
      hunks.forEach((h, i) => {
        if (result.touched.some((t) => t.from <= h.newTo && h.newFrom <= t.to)) s.adjusted[ids[i]!] = Date.now()
      })
    }
    if (result.baseline !== base) {
      const text = crlf ? result.baseline.replace(/\r\n/g, '\n') : result.baseline
      if (view) stageText(ctx.dir, view, file, text, mode)
      else keepSnapshot(ctx.project, ctx.epic, file, text)
    }
  }
  for (const one of staged ?? []) {
    /* Found again by the words around it: where the new text now stands. */
    const at = after.indexOf(one.new)
    s.accepted.push({
      n: s.next++,
      id: one.id,
      kind: 'staged',
      file,
      old: one.old.slice(0, KEEP_TEXT),
      new: one.new.slice(0, KEEP_TEXT),
      before: at === -1 ? '' : after.slice(Math.max(0, at - 40), at),
      after: at === -1 ? '' : after.slice(at + one.new.length, at + one.new.length + 40),
      why: one.why,
      at: Date.now(),
      by: one.by,
      ...(one.adjusted ? { adjusted: true } : {}),
      filer: one.filer,
    })
  }
  keepState(ctx.project, ctx.epic)
}

/** Change a reason: remembered beside the change, keyed by its stable id. */
export function setReason(ctx: Ctx, id: string, why: string): boolean {
  const c = compute(ctx)
  const one = c.review.changes.find((m) => m.id === id)
  if (!one) return false
  if (why) c.state.reasons[id] = { why, at: Date.now() }
  else delete c.state.reasons[id]
  keepState(ctx.project, ctx.epic)
  return true
}

/**
 * Put back what an accepted change replaced, in the file AND the baseline.
 * Found again by the words around it, because the file may have moved on.
 */
export function cancelAccepted(ctx: Ctx, n: number): { ok: true } | { ok: false; why: string } {
  const s = stateOf(ctx.project, ctx.epic)
  const one = s.accepted.find((r) => r.n === n && !r.cancelled)
  if (!one) return { ok: false, why: 'That accepted change is no longer on the list.' }
  if (one.kind === 'new' || one.kind === 'deleted') return { ok: false, why: 'A file accepted as new or deleted is answered in git, not here.' }
  const read = readText(ctx, one.file)
  if (!read) return { ok: false, why: `${one.file} could not be read.` }
  const spot = (text: string): { from: number; to: number } | null => {
    for (const [pre, post] of [[one.before, one.after], [one.before, ''], ['', one.after]] as const) {
      if (!pre && !post && one.kind !== 'disk') continue
      const needle = pre + one.new + post
      if (!needle) continue
      const first = text.indexOf(needle)
      if (first !== -1 && text.indexOf(needle, first + 1) === -1) return { from: first + pre.length, to: first + pre.length + one.new.length }
    }
    if (one.new) {
      const first = text.indexOf(one.new)
      if (first !== -1 && text.indexOf(one.new, first + 1) === -1) return { from: first, to: first + one.new.length }
    }
    return null
  }
  const at = spot(read.text)
  if (!at) return { ok: false, why: `The words around that change have been rewritten since, so it is not put back automatically: ${one.file} no longer has them to find.` }
  const from = bytesOf(read.text.slice(0, at.from))
  const done = writeRange(ctx.epic, { file: one.file, from, to: from + bytesOf(one.new), text: one.old, was: hashOf(read.bytes) }, ctx.project)
  if (!done.ok) return { ok: false, why: done.why }
  /* The baseline had taken the new words in; it gives them back too, so the
     put-back is not a change to review. Where it cannot be found there, the
     difference simply shows as an ordinary change. */
  const view = trackedView(ctx)
  let baseText: string | null = null
  let mode = '100644'
  if (view) {
    const base = gitBase(ctx, view, one.file)
    if (base) {
      baseText = base.text
      mode = base.mode
    }
  } else baseText = snapshotOf(ctx.project, ctx.epic, one.file)
  if (baseText !== null) {
    const crlf = read.text.includes('\r\n') && !baseText.includes('\r')
    const base = crlf ? baseText.replace(/\n/g, '\r\n') : baseText
    const where = spot(base)
    if (where) {
      const next = base.slice(0, where.from) + one.old + base.slice(where.to)
      const out = crlf ? next.replace(/\r\n/g, '\n') : next
      if (view) stageText(ctx.dir, view, one.file, out, mode)
      else keepSnapshot(ctx.project, ctx.epic, one.file, out)
    }
  }
  one.cancelled = true
  keepState(ctx.project, ctx.epic)
  return { ok: true }
}

/** Accepted suggestions were taken back whole (`took.ts`): they are off the list, and out of the next commit's message. */
export function markCancelled(project: string, epic: string, ids: readonly string[]): void {
  const s = stateOf(project, epic)
  for (const one of s.accepted) if (ids.includes(one.id)) one.cancelled = true
  keepState(project, epic)
}

/** Accepted changes not yet in a commit, oldest first (not those cancelled since). */
export function acceptedSinceCommit(project: string, epic: string): Accepted[] {
  return stateOf(project, epic).accepted.filter((r) => !r.committed && !r.cancelled)
}

/** A commit was made: what was accepted until now is in it. */
export function markCommitted(project: string, epic: string): void {
  const s = stateOf(project, epic)
  for (const one of s.accepted) one.committed = true
  keepState(project, epic)
}
