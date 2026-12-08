import { projectKey, sameParts, spaceIdsOf, storageOf, type EpicPart, type Goto, type Passage, type SpaceLike } from 'kehikot-module-protocol'
import { PROJECT_PAPER } from './lib/tree-paper.ts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useHost, type KeptCodec } from 'kehikot-module-protocol/client/react'
import { pdfFind } from './pdf/finding.ts'

/** The kept string as the host keeps it: `remembered.ts` reads and writes its own spelling. */
const AS_WRITTEN: KeptCodec<string> = { read: (state) => state, write: (state) => state }

import type { Standing } from '../git.ts'
import type { Check, Proposal } from '../latex/propose.ts'
import { seenOf } from '../latex/seen.ts'
import type { Paper } from '../store.ts'
import type { Broke } from '../took.ts'
import { json, knownAs, post, standIn, standingIn } from './api.ts'
import { headerDrawn, rememberHeaderDrawn } from './header-fallback.tsx'
import { useChanges } from './use-changes.ts'
import { useShown } from './use-shown.ts'

/**
 * Which paper this page is on, and the conversation with whatever framed it.
 *
 * ## What this hook is, after the reader went
 *
 * It used to hold everything: the paper, the in-prose correction, the
 * comparison against a paper that changed on disk. The page is a source editor
 * beside a compiled PDF now, and the text of the files, the saving of them and
 * what to do when one moves on disk are `use-source.ts`'s; the build is
 * `use-build.ts`'s. What is left here is what was always this hook's alone:
 *
 *  - **Which epic, in which project** — from the host's greeting and contexts
 *    when framed, from the page's own address when not.
 *  - **The paper's shape** — its files, their hashes, its sections. Not its
 *    text.
 *  - **The wire** — the passage the canvas holds, the passage this page says,
 *    a `kehikot.goto` arriving.
 *  - **Two polls**, kept as they were: the suggestions waiting on this paper,
 *    and where its repository stands plus what its files hash to NOW. That
 *    second answer is how the page learns a file moved under it.
 *
 * ## Fetching is keyed to the epic CHANGING
 *
 * The host sends a context after every selection change anywhere on the
 * canvas. Re-reading the paper on each would throw away an editor somebody is
 * typing in. So a context that names the epic and project already on screen
 * changes nothing here.
 *
 * ## The parts the canvas is pointed at ride past that, and re-read nothing
 *
 * `context.parts` is every part of the open epic, each saying whether a person
 * picked it and which files of the paper are its own. It is read off EVERY
 * context, before the question of whether the epic moved, because picking a
 * part is exactly a context in which the epic did not move. And it is held as
 * its own piece of state, apart from the paper: a change of focus is a change
 * in what is SHOWN of a paper this page already has, so it redraws the lists
 * and the pages and does not read the paper again — no `/api/paper`, and the
 * editor is not rebuilt under somebody's hands. `src/focus.ts` has what a
 * file's anchor is; the rule is the protocol's, and this only carries the list.
 */

export type Sight =
  /** Framed, and nothing has greeted this page yet. */
  | { at: 'listening' }
  /** Not framed, and the address names no epic. */
  | { at: 'alone' }
  | { at: 'no-epic' }
  /** `where` is the folder a paper would go in, when the server could say. */
  | { at: 'no-paper'; epic: string; why: string; where: string | null }
  | { at: 'no-project'; why: string }
  | { at: 'asking'; epic: string }
  | { at: 'reading'; paper: Paper }
  | { at: 'broke'; why: string }

export type GotoHandler = (goto: Goto, answer: (found: boolean, why?: string) => void) => void
/** What takes a press on one of this page's header or footer items (`place: 'footer'`): nothing for "taken", a sentence for "not taken, and why". */
export type PressHandler = (press: { item: string; value?: string | boolean; place?: 'header' | 'footer' }) => string | void
/** With no paper open there is nothing declared, so nothing to press. */
const NO_PRESS: PressHandler = () => 'No paper is open here.'

export type StartFrom = { template: string } | { folder: string }

/** What the server says beside the list of changes waiting for review. */
export interface ReviewFacts {
  /** Auto accept, as remembered on this machine for this project and epic. */
  auto: boolean
  /** Go to the next change after answering one. */
  jump: boolean
  /** While git is in the middle of a merge or the like: the sentence, and answering is refused. */
  readOnly: string | null
  /** Suggestions kept on this machine that cannot be shown, in words: an empty list is then not "none waiting". */
  unread: string | null
  /** What changes are compared with, in words; null before the first answer. */
  baseline: { mode: 'git' | 'snapshot'; says: string } | null
  /** The changes accepted lately that can still be cancelled, newest first. */
  accepted: { n: number; file: string; old: string; new: string; why: string; at: number; by: 'author' | 'auto'; kind: string }[]
  /** Files left out of the comparison, and why. */
  untracked: { file: string; why: string }[]
  /**
   * Suggestions declined, set aside or withdrawn, newest first, with the reason given for a declined one ('' for none):
   * the history the Changes pane shows under Declined, never over the source (2.26.1).
   */
  declined: Declined[]
  /** Whether the paper compiles with every suggestion accepted together. Null when nothing is said of it. */
  together: Check | null
  /** The last accept, when the paper compiled before it and does not now. */
  broke: Broke | null
}

/** What became of an answer: what is still waiting, whether it was taken, and whether it was not because the words are others now. */
export interface Answered {
  left: Proposal[]
  ok: boolean
  changed: boolean
  /** Not taken, because the paper would not compile with it: the sentence. A second press takes it anyway. */
  breaks: string | null
  /** A decline: every suggestion this press declined, which Undo puts back while it is offered. */
  undoes?: string[]
  /** A decline: whether an agent session that filed it is there to be told. */
  tells?: boolean
}

/** One suggestion that went without being accepted, as the history of them lists it. */
export interface Declined {
  id: string
  file: string
  old: string
  new: string
  why: string
  at: number
  reason: string
  /** How many went with it, as one group. */
  count: number
  /**
   * What became of it (#72): declined by the person, set aside because the person accepted a change
   * to the same words, or withdrawn by the agent. Absent from an older server: declined.
   */
  how?: 'declined' | 'superseded' | 'withdrawn'
  /** Where it was in its file (bytes), to go back to the passage. */
  from?: number
}

const NO_FACTS: ReviewFacts = { auto: false, jump: true, readOnly: null, unread: null, baseline: null, accepted: [], untracked: [], declined: [], together: null, broke: null }

function factsOf(body: Record<string, unknown>): ReviewFacts | null {
  if (typeof body.auto !== 'boolean') return null
  return {
    auto: body.auto,
    jump: body.jump !== false,
    readOnly: typeof body.readOnly === 'string' ? body.readOnly : null,
    unread: typeof body.unread === 'string' ? body.unread : null,
    baseline: (body.baseline as ReviewFacts['baseline']) ?? null,
    accepted: Array.isArray(body.accepted) ? (body.accepted as ReviewFacts['accepted']) : [],
    untracked: Array.isArray(body.untracked) ? (body.untracked as ReviewFacts['untracked']) : [],
    declined: Array.isArray(body.declined) ? (body.declined as Declined[]) : [],
    together: (body.together as Check | null | undefined) ?? null,
    broke: (body.broke as Broke | null | undefined) ?? null,
  }
}

const ID = 'kehikot.paper'

/** What the host's cover says while this page opens a paper (protocol 2.84.0): on the first load and after a switch. */
export const LOADING_PAPER = 'Loading the paper…'

/** One empty list, so that "no parts" is the same value every time it is said. */
const NO_PARTS: readonly EpicPart[] = []
const NO_SPACE: readonly string[] = []


function asStanding(value: unknown): Standing | null {
  if (!value || typeof value !== 'object') return null
  const at = (value as { at?: unknown }).at
  if (at === 'clean' || at === 'nogit') return { at }
  if (at === 'ready') {
    const files = (value as { files?: unknown }).files
    return { at, files: Array.isArray(files) ? files.filter((one): one is string => typeof one === 'string') : [] }
  }
  if (at === 'refused') {
    const why = (value as { why?: unknown }).why
    return { at, why: typeof why === 'string' ? why : 'git refused this commit and did not say why.' }
  }
  return null
}

function asHashes(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const out: Record<string, string> = {}
  for (const [file, hash] of Object.entries(value as Record<string, unknown>)) {
    if (typeof hash === 'string') out[file] = hash
  }
  return out
}

/**
 * Whether the host's context says this page is not shown (2.8.0): this module's container is folded
 * (`containers[].folded`, protocol 2.9.0), or the canvas is on "All epics" (`scope: 'project'`),
 * under which a host covers a module that works on one epic. What else hides a page — another
 * kehikko, a hidden tab — reaches the page another way (`use-shown.ts`).
 */
export function hiddenBy(context: { containers?: readonly { module: string; folded?: boolean }[]; scope?: string }): boolean {
  if (context.scope === 'project') return true
  return context.containers?.find((one) => one.module === ID)?.folded === true
}

export function projectFromUrl(search: string): string | null {
  const asked = new URLSearchParams(search).get('project')?.trim()
  return asked ? asked : null
}

export function epicFromUrl(search: string): string | null {
  const asked = new URLSearchParams(search).get('epic')?.trim()
  return asked ? asked : null
}

export function usePaper(framed: boolean) {
  const [sight, setSight] = useState<Sight>(() => (framed ? { at: 'listening' } : { at: 'alone' }))
  const [said, setSaid] = useState('')
  const [saving, setSaving] = useState<Standing>({ at: 'nogit' })
  /** What every file of the paper hashes to on disk, as of the last poll. Null before the first. */
  const [disk, setDisk] = useState<Record<string, string> | null>(null)
  const [nudge, setNudge] = useState(0)
  const askAgain = useCallback(() => setNudge((n) => n + 1), [])
  /** The open epic's parts, as the host last said them. `[]` from a host that has none to say, and when nothing frames this page. */
  const [parts, setParts] = useState<readonly EpicPart[]>(NO_PARTS)
  /** The space the canvas is on, on the tree of spaces: ids, root first; `[]` for Root and off the tree. */
  const [space, setSpace] = useState<readonly string[]>(NO_SPACE)
  /** The host's context says this page is not shown: its container folded, or the canvas on "All epics". */
  const [hostHides, setHostHides] = useState(false)

  const goto = useRef<GotoHandler>(() => {})
  /* The open paper's workspace puts its handler here, as it does for `goto`,
     and counts the presses a host sent: a host that sends one draws the header. */
  const press = useRef<PressHandler>(NO_PRESS)
  const [pressed, setPressed] = useState(headerDrawn)
  /** What the host keeps for this container (this Paper on this kehikko), as the host store holds it: read where it is needed. */
  const kept = useRef<string | null>(null)
  const standingOn = useRef<string | null | undefined>(undefined)
  const standingInRef = useRef<string | null | undefined>(undefined)
  const asking = useRef(0)

  const look = useCallback(async (epic: string) => {
    const mine = (asking.current += 1)
    if (standingIn() === null) {
      setSight({ at: 'no-project', why: '' })
      setSaid('')
      return
    }
    setSight({ at: 'asking', epic })
    setDisk(null)
    try {
      const body = await json('/api/paper', { epic })
      /* A slower answer about an epic the canvas has since left. */
      if (mine !== asking.current) return
      if (body.ok === true && body.paper) {
        setSight({ at: 'reading', paper: body.paper as Paper })
        setSaid('')
        return
      }
      if (body.project === null) {
        setSight({ at: 'no-project', why: String(body.error ?? '') })
        return
      }
      setSight({
        at: 'no-paper',
        epic,
        why: String(body.error ?? ''),
        where: typeof body.where === 'string' && body.where ? body.where : null,
      })
      setSaid('')
    } catch (e) {
      if (mine !== asking.current) return
      setSight({ at: 'broke', why: `The paper for ${epic} could not be read: ${(e as Error).message}` })
    }
  }, [])

  useEffect(() => {
    if (framed) return
    standIn(projectFromUrl(window.location.search))
    const asked = epicFromUrl(window.location.search)
    if (asked) void look(asked)
  }, [framed, look])

  /**
   * What a greeting and every later context both do, after `useHost` has done
   * what is the same in every module: the theme is already on `<html>`.
   *
   * The parts are held HERE rather than read off the hook; the passage is the
   * hook's, by the rule `useHost` is given below.
   */
  const arrived = (
    context: {
      epic: string | null
      projectPath?: string | null
      projectId?: string | null
      parts?: readonly EpicPart[]
      containers?: readonly { module: string; folded?: boolean }[]
      scope?: string
      storage?: unknown
      space?: unknown
    },
    greeting: boolean,
  ) => {
    /* On the tree of spaces the project has one paper, whichever space the canvas is on; the space is which
       part of it is on show (`spaceNarrowed`). Root, `[]`, shows all of it. */
    const onTree = storageOf(context) === 'tree'
    const here = onTree ? spaceIdsOf(context.space as SpaceLike | null | undefined) : []
    setSpace((was) => (was.join('/') === here.join('/') ? was : here))
    const epicOf = onTree ? PROJECT_PAPER : context.epic
    /* Before the early returns below: folding is news even when the epic is not. */
    setHostHides(hiddenBy(context))
    /* Before anything is remembered or looked up: what the place the host kept is compared by. */
    knownAs(projectKey(context)?.by === 'id' ? (context.projectId as string) : null)
    /* Compared by value: a host composes the list afresh for every context
       it sends, and one that says what the last one said must not redraw a
       PDF. Before the early return below, which is about the EPIC. */
    const said = Array.isArray(context.parts) ? context.parts : NO_PARTS
    setParts((was) => (sameParts(was, said) ? was : said))

    /* A greeting is a new conversation: whatever this page believed about
       where the canvas stood belonged to the last one. */
    if (greeting) {
      standingOn.current = undefined
      standingInRef.current = undefined
    }
    const project =
      typeof context.projectPath === 'string' && context.projectPath.trim() ? context.projectPath.trim() : null
    const relocated = standingInRef.current !== project
    standingInRef.current = project
    if (relocated) standIn(project)

    if (!relocated && epicOf === standingOn.current) return
    standingOn.current = epicOf

    if (epicOf === null) {
      setSight(project === null ? { at: 'no-project', why: '' } : { at: 'no-epic' })
      setSaid('')
      return
    }
    void look(epicOf)
  }

  /**
   * The host: the protocol's `useHost`, which is the connection, the grace
   * before "nobody is there", the theme on `<html>`, and the reload of a page
   * that finds it is older than its own server. The handlers are read through
   * a ref inside it, so the newest is the one called.
   *
   * `same.passage` is this file's own rule for when the passage the canvas
   * holds is the one it was: a passage whose section ends somewhere else is
   * still the same passage. Typing moves the end of the section the caret is
   * in, this page publishes that, the host says it back — and a passage that
   * changed identity on every keystroke would redraw the marks over a PDF
   * nobody had moved in.
   */
  const host = useHost(
    ID,
    {
      onHello: (context) => arrived(context, true),
      onContext: (context) => arrived(context, false),
      onGoto: (message, answer) => goto.current(message, answer),
      /* The host's find bar: the client's own search, once every sheet of the PDF has its words laid out (`pdf/finding.ts`). */
      onFind: pdfFind.onFind,
      onPress: (pressing) => {
        rememberHeaderDrawn()
        setPressed(true)
        return press.current(pressing)
      },
    },
    {
      gotoBackstop: 900,
      same: { passage: samePassage },
      kept: AS_WRITTEN,
      /* The kept view (protocol 2.70.0) keeps what this page does not keep itself: the compile log's
         toggle. The scroll of the source and of the PDF, the pane and the file are kept per paper in
         `remembered.ts`; the chapter switch moves a file to a part, Jump follows the paper's own
         setting and Auto accept is kept per project — none of those is pressed back. Nor is reading clean:
         it hides what a change removes, so it is on only while somebody has just asked for it. */
      keepView: { scroll: false, except: ['pane', 'file', 'chapter', 'auto', 'jump', 'clean'] },
    },
  )
  /* The host's cover stays up until what this page shows is drawn (protocol 2.70.0): the paper, or the
     words for why there is none. Never held back for visibility — a covered page is a hidden page. */
  const drawn = sight.at === 'reading' || sight.at === 'no-paper' || sight.at === 'no-project' || sight.at === 'broke' || sight.at === 'no-epic'
  const { ready, loading } = host
  /* While another epic's paper is opened, the host's cover again, in this module's words (protocol 2.84.0). */
  useEffect(() => {
    if (drawn) ready()
    else loading(LOADING_PAPER)
  }, [drawn, ready, loading])
  /* The container's string, which the host store replaces when the person moves to another kehikko. */
  kept.current = host.kept
  const { where, resize, request, point, passage: pointed, header, footer, answers, drawsHeader, drawsFooter, activity } = host
  /* Whether the host draws this module's header: its own word when it has one (1.4.0), else a press having arrived. */
  const hostDraws = drawsHeader ?? pressed

  /** Start a paper for an epic that has none: the plain article, a built-in template, or a copy of a folder. Answers why not, or null. */
  const start = useCallback(async (epic: string, from?: StartFrom): Promise<string | null> => {
    if (standingIn() === null) return 'No project is open.'
    try {
      /* On the tree, the section started is the space the canvas is on. */
      const body = await post('/api/paper', { epic }, { ...(from ?? {}), space })
      if (body.ok === true && body.paper) {
        setSight({ at: 'reading', paper: body.paper as Paper })
        setSaid('')
        return null
      }
      return String(body.error ?? 'That paper could not be started.')
    } catch (e) {
      return `A paper for ${epic} could not be started: ${(e as Error).message}`
    }
  }, [space])

  const showing = useRef<Paper | null>(null)
  showing.current = sight.at === 'reading' ? sight.paper : null

  /** The paper's shape, re-read by somebody who just changed it: a save, an accepted suggestion. */
  const setPaper = useCallback((paper: Paper) => {
    if (showing.current && showing.current.epic !== paper.epic) return
    setSight({ at: 'reading', paper })
    setDisk(paper.hashes)
  }, [])

  const [proposals, setList] = useState<Proposal[]>([])
  /* The list as last heard, which may be a moment ahead of the one drawn (`waiting`). */
  const latest = useRef<Proposal[]>([])
  const setProposals = useCallback((list: Proposal[]) => {
    latest.current = list
    setList(list)
  }, [])
  /* The list as it is DRAWN: what the person has before them, and what an answer says they saw. */
  const waiting = useRef<Proposal[]>([])
  waiting.current = proposals
  const [facts, setFacts] = useState<ReviewFacts>(NO_FACTS)
  /** The paper the list of suggestions has been HEARD for: before that an empty list is not "none waiting". */
  const [heardFor, setHeardFor] = useState<string | null>(null)
  const epicOnScreen = sight.at === 'reading' ? sight.paper.epic : null

  /*
   * What has been suggested, what is waiting to be saved, and what each file is on disk: one
   * answer, asked while this page is shown and when its server says something moved
   * (`use-changes.ts`). It used to be two polls every four seconds each, folded or not.
   */
  useEffect(() => {
    if (epicOnScreen !== null) return
    setProposals([])
    setFacts(NO_FACTS)
    setSaving({ at: 'nogit' })
  }, [epicOnScreen])

  const shown = useShown(hostHides)
  useChanges(epicOnScreen, shown, nudge, (body) => {
    /* Not taken, so not tagged: the next ask is answered in full (`use-changes.ts`, #70). */
    if (epicOnScreen === null) return false
    if (Array.isArray(body.proposals)) {
      setProposals(body.proposals as Proposal[])
      const next = factsOf(body)
      if (next) setFacts((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next))
      setHeardFor(epicOnScreen)
    }
    if (typeof body.said === 'string' && body.said) setSaid(body.said)
    const read = asStanding(body.standing)
    if (read) setSaving(read)
    const now = asHashes(body.hashes)
    if (now) setDisk((was) => (sameHashes(was, now) ? was : now))
    return true
  })

  /* One decision at a time. Accepting writes a file and commits it; two of
     those racing is two writers on one file and two `git commit`s on one
     index. */
  const deciding = useRef(false)
  const [busy, setBusy] = useState(false)
  /** Run before a suggestion is accepted: the editor saves what it holds, so the file on disk is the one on screen. */
  const before = useRef<() => Promise<boolean>>(async () => true)

  const answerOne = useCallback(
    async (
      id: string,
      decision: 'accept' | 'reject',
      options: {
        replaces?: Record<string, string>
        confirm?: boolean
        reason?: string
        /**
         * The words that were on the screen (`latex/seen.ts`), worked out once what the editor holds is
         * saved, from the list as it then is. Left out: the list as it is drawn when this is called.
         */
        seen?: (now: readonly Proposal[]) => Record<string, string>
        /** The person has been told that the paper would not compile with it, and pressed again. */
        anyway?: boolean
        /** Accepted with others, with one press: taken back with one too. */
        batch?: string
      } = {},
    ): Promise<Answered | null> => {
      const paper = showing.current
      if (!paper || deciding.current) return null
      /* Taken NOW, before anything is waited for: what arrives meanwhile has not been seen. */
      const drawn = seenOf(waiting.current, id)
      deciding.current = true
      setBusy(true)
      try {
        if (decision === 'accept' && !(await before.current())) {
          setSaid('The file has to be saved before a suggestion about it can be accepted, and it could not be.')
          return null
        }
        const body = await post(
          '/api/proposal',
          { epic: paper.epic },
          {
            id,
            decision,
            seen: options.seen ? options.seen(latest.current) : drawn,
            ...(options.replaces && Object.keys(options.replaces).length ? { replaces: options.replaces } : {}),
            ...(options.confirm ? { confirm: true } : {}),
            ...(options.anyway ? { anyway: true } : {}),
            ...(options.batch ? { batch: options.batch } : {}),
            ...(decision === 'reject' && options.reason ? { reason: options.reason } : {}),
          },
        )
        const left = Array.isArray(body.proposals) ? (body.proposals as Proposal[]) : null
        if (left) setProposals(left)
        const next = factsOf(body)
        if (next) setFacts(next)
        if (body.paper) setPaper(body.paper as Paper)
        setSaid(body.ok === true ? String(body.said ?? '') : String(body.error ?? 'That suggestion was not answered.'))
        const undoes = Array.isArray(body.undoes) ? (body.undoes as unknown[]).filter((one): one is string => typeof one === 'string') : []
        return left
          ? { left, ok: body.ok === true, changed: body.changed === true, breaks: body.breaks === true ? String(body.says ?? body.error ?? '') : null, ...(undoes.length ? { undoes, tells: body.tells === true } : {}) }
          : null
      } catch (e) {
        setSaid(`That suggestion could not be answered: ${(e as Error).message}`)
        return null
      } finally {
        deciding.current = false
        setBusy(false)
        askAgain()
      }
    },
    [askAgain, setPaper, setProposals],
  )

  /**
   * The person's own settings and notes about the changes waiting: Auto accept,
   * a reason, cancelling a change accepted lately. Not on the MCP door.
   */
  const review = useCallback(
    async (body: Record<string, unknown>): Promise<boolean> => {
      const paper = showing.current
      if (!paper) return false
      /* A checkbox answers at once; the server's word replaces it. */
      if (body.action === 'auto') setFacts((was) => ({ ...was, auto: body.on === true }))
      if (body.action === 'jump') setFacts((was) => ({ ...was, jump: body.on === true }))
      try {
        const answer = await post('/api/review', { epic: paper.epic }, body)
        if (Array.isArray(answer.proposals)) setProposals(answer.proposals as Proposal[])
        const next = factsOf(answer)
        if (next) setFacts(next)
        if (answer.paper) setPaper(answer.paper as Paper)
        if (typeof answer.said === 'string' && answer.said) setSaid(answer.said)
        else if (answer.ok !== true && typeof answer.error === 'string') setSaid(answer.error)
        return answer.ok === true
      } catch (e) {
        setSaid(`That could not be saved: ${(e as Error).message}`)
        return false
      } finally {
        askAgain()
      }
    },
    [askAgain, setPaper],
  )

  /** Ask for the list now, and answer it: after something changed the files, the offsets in the one held are of the old text. */
  const refreshProposals = useCallback(async (): Promise<Proposal[] | null> => {
    const paper = showing.current
    if (!paper) return null
    try {
      const body = await json('/api/proposals', { epic: paper.epic })
      if (!Array.isArray(body.proposals)) return null
      setProposals(body.proposals as Proposal[])
      const next = factsOf(body)
      if (next) setFacts(next)
      return body.proposals as Proposal[]
    } catch {
      return null
    } finally {
      /* A list taken from outside `/api/changes`: asked again in full, so a tag never names another (#70). */
      askAgain()
    }
  }, [askAgain])

  /**
   * @param anyway the person was told that the paper would not compile with them, or that it compiles with all of them together
   * @param only the suggestions the button counted, by id: what is walked under a part pick, so "Accept all 3" takes those 3
   */
  const acceptAll = useCallback(async (anyway = false, only?: readonly string[]): Promise<void> => {
    /* By id, from the list as it stood when the button was pressed: accepting
       one can drop another, and a suggestion that arrives mid-way was not what
       the person said yes to. */
    const list = waiting.current
    const asked = list.filter((p) => !p.held && p.kind !== 'deleted' && (only === undefined || only.includes(p.id))).map((p) => p.id)
    let left: Proposal[] = list
    let changed = 0
    let breaks = 0
    let still = 0
    const batch = `all-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    for (const id of asked) {
      if (!left.some((p) => p.id === id)) continue
      /* As they were when it was pressed, every one: a revision that comes while they are being taken is left. */
      const after = await answerOne(id, 'accept', { seen: () => seenOf(list, id), anyway, batch })
      if (!after) return
      if (after.changed) changed += 1
      if (after.breaks !== null) breaks += 1
      else if (!after.ok && !after.changed && after.left.some((p) => p.id === id)) still += 1
      left = after.left
    }
    if (changed) setSaid(`${changed === 1 ? 'One change was' : `${changed} changes were`} left: changed while the rest were being accepted. Look at ${changed === 1 ? 'it' : 'them'} again.`)
    else if (breaks) setSaid(`${breaks === 1 ? 'One change was' : `${breaks} changes were`} left: the paper would not compile with ${breaks === 1 ? 'it' : 'them'}.`)
    else if (still) setSaid(`${still === 1 ? 'One change was' : `${still} changes were`} left: not accepted as the file now is. Look at ${still === 1 ? 'it' : 'them'} again.`)
  }, [answerOne])

  /** Commit the paper to its own repository. The files are already written; this is the history. */
  const save = useCallback(async (): Promise<void> => {
    const paper = showing.current
    if (!paper || deciding.current) return
    deciding.current = true
    setBusy(true)
    try {
      const body = await post('/api/save', { epic: paper.epic })
      setSaid(String(body.said ?? body.error ?? ''))
    } catch (e) {
      setSaid(`That could not be committed: ${(e as Error).message}`)
    } finally {
      deciding.current = false
      setBusy(false)
      askAgain()
    }
  }, [askAgain])

  /** Ask the host to keep a string. Said once per change, and a host that refuses or is not there is not an error: see `remembered.ts`. */
  const { remember } = host
  const keep = useCallback((state: string) => {
    if (kept.current === state) return
    kept.current = state
    /* Through the store, so the write names the kehikko it is for and the store holds it. */
    remember(state)
  }, [remember])

  /**
   * Say which documents this container is showing (`showing.set`), so that a
   * neighbour can narrow to them. Said once per change — the list is compared
   * as its paths, so a paper re-read after a save says nothing — and fire and
   * forget like `keep`: a host that refuses, never learned the method or is
   * not there is not a fault in this page.
   */
  /* `''` and not null: a container that has said nothing is showing nothing, so saying so is no news. */
  const told = useRef('')
  const show = useCallback((documents: Passage[]) => {
    const key = documents.map((one) => one.path).join('\n')
    if (told.current === key) return
    told.current = key
    void request('showing.set', { refs: [], documents }).catch(() => {})
  }, [request])

  /**
   * Try again, after this app's own server has answered again: a paper that
   * could not be opened is asked for once more, and one that is open has its
   * standing read now rather than at the next poll.
   */
  const again = useCallback(() => {
    const on = standingOn.current ?? (framed ? null : epicFromUrl(window.location.search))
    if (on && showing.current === null) void look(on)
    askAgain()
  }, [framed, look, askAgain])

  return useMemo(
    () => ({
      sight,
      /** Whether anything is framing this page, and what the canvas is on: what the shared cover asks. */
      where,
      projectPath: host.projectPath,
      epic: host.epic,
      said,
      setSaid,
      resize,
      point,
      pointed,
      /** Ask the host something: `parts.set`, `content.changed`. Rejects when it refuses or is not there. */
      request,
      /** Hand a web address to the canvas (`address.open`), for the module there that shows pages. Null when nothing took it. */
      openAddress: host.openAddress,
      parts,
      /** The space the canvas is on, on the tree of spaces; `[]` for Root and off the tree. */
      space,
      goto,
      /** Where the workspace puts what takes a header press, and how it declares the items (`kehikot.header`). */
      press,
      header,
      /** Declare the footer's items (`kehikot.footer`, 2.38.0), and whether the host draws them: only when `drawsFooter` is true. */
      footer,
      drawsFooter,
      /** What this module's things are doing now, for the host's Inbox (`activity.set`). Replaces the whole list. */
      activity,
      /** Whether the host draws the header: its greeting says (`drawsHeader`), and from an older host a press having arrived does. */
      hostDraws,
      /** The methods the host answers for this module, or null from a host that does not say. */
      answers,
      kept,
      keep,
      show,
      start,
      setPaper,
      setProposals,
      proposalsHeard: heardFor !== null && heardFor === epicOnScreen,
      disk,
      proposals,
      facts,
      review,
      refreshProposals,
      answerOne,
      acceptAll,
      before,
      busy,
      saving,
      save,
      askAgain,
      again,
    }),
    [sight, where, host.projectPath, host.epic, said, resize, point, pointed, request, host.openAddress, parts, space, keep, show, start, setPaper, disk, proposals, facts, review, refreshProposals, heardFor, epicOnScreen, answerOne, acceptAll, busy, saving, save, askAgain, again, header, footer, drawsFooter, activity, hostDraws, answers],
  )
}

/**
 * Two passages, by value — the section included.
 *
 * It used not to be, and that was a quiet bug: a module that shows slides points at a section with
 * no range and no page, so two different sections of one file compared equal
 * and the second never reached this page.
 */
function samePassage(a: Passage | null, b: Passage | null): boolean {
  if (a === null || b === null) return a === b
  return (
    a.path === b.path && a.page === b.page && a.from === b.from && a.to === b.to && a.quoted === b.quoted
    && (a.section?.title ?? null) === (b.section?.title ?? null)
    && (a.section?.from ?? null) === (b.section?.from ?? null)
  )
}

function sameHashes(a: Record<string, string> | null, b: Record<string, string>): boolean {
  if (a === null) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((key) => a[key] === b[key])
}
