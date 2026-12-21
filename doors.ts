import { createHash } from 'node:crypto'
import { PLACE_PARAM, PLACE_TOKEN, doorContext, doorSpaceOf, spaceArgument } from 'kehikot-module-protocol'
import { DOOR_PROJECT_SAYS, establishBuild, mintTicket, refuseTicket, resolveDoorProject, type Reply as DoorReply } from 'kehikot-module-protocol/serve'
import { existsSync } from 'node:fs'
import { join, relative } from 'node:path'

import { commitPaper, commitStaged, saveMessage, standing, standingStaged, type Committed, type Standing } from './git.ts'
import {
  acceptChange,
  acceptedSinceCommit,
  afterWrite,
  cancelAccepted,
  cancelChange,
  ctxOf,
  explain,
  isGitBacked,
  markCommitted,
  reviewOf,
  setAuto,
  setJump,
  setReason,
  type Ctx,
  type Review,
} from './review.ts'
import { readChapters, republish, setChapters } from './chapters.ts'
import { buildStatus, compile, compilePart, partStatus, readPdf, syncForward, syncReverse } from './compile/build.ts'
import { checkOf, checksAreOn, checksFor, errorForAgent, textKey } from './compile/check.ts'
import { installer } from './compile/install.ts'
import type { PieceId } from './compile/toolchain.ts'
import { MAX_EDIT_BYTES, bytesOf } from './latex/edit.ts'
import { plainText, spanOf } from './latex/parse.ts'
import { changeSaid, lostBetween, type Lost } from './latex/kept.ts'
import { passageOf, propose, refile, runsTogether, standsIn, withRanges } from './latex/propose.ts'
import { piecesOf } from './latex/whole.ts'
import { LOOK_AGAIN, allSeen, outOfDateBecause, relatedTo } from './latex/seen.ts'
import { ID, MANIFEST, VERSION } from './manifest.ts'
import { moveIntoTree } from './move.ts'
import { onProjectLeft, vouched } from './stale.ts'
import { reasonsGiven } from './tell.ts'
import { brokeOf, noteAccept, toKnow, undoAccept } from './took.ts'
import type { Check, Proposal } from './latex/propose.ts'
import {
  MAX_DECLINE_REASON,
  cleanReason,
  declinedKept,
  filerOf,
  undoDecline,
  rememberFiler,
  setDeclinedReason,
  type Outcome,
  groupOf,
  keep,
  carryAll,
  lostBecause,
  measured,
  mintToken,
  notShown,
  outcomesFor,
  overlaps,
  pendingFor,
  proposalById,
  remeasure,
  reviseByFiler,
  reviseOne,
  setWhy,
  settle,
  storeTrouble,
  withdraw,
  findInProject,
} from './proposals.ts'
import {
  MAIN,
  PAPERS_AT,
  PROJECT_PAPER,
  filesOfSpace,
  packageSaid,
  paperAt,
  paperKey,
  filesOf,
  hashOf,
  hashesOf,
  isEpic,
  keepsPapers,
  listPapers,
  paperRoot,
  projectOf,
  readFigure,
  readPaper,
  readSource,
  sourceBytes,
  startPaper,
  whereItWouldGo,
  writeFile,
  writeRange,
  writeRanges,
  type Paper,
  type PlacedBlock,
  type StartFrom,
} from './store.ts'
import { templateList } from './templates.ts'
import { learnTree, treeOf } from './tree.ts'

/**
 * Every door this app answers on that is not the page itself.
 *
 * ## Why this is a file of functions rather than a server
 *
 * Lifted, argument and all, from a sibling module, because the argument is not
 * about any one module. A module is ONE ORIGIN or it is nothing: the protocol refuses a
 * manifest whose `entry` points anywhere but the origin that served the
 * manifest, and it is right to — a program that could name somebody else's page
 * would be a program that could have the host frame somebody else. So the
 * manifest, the health check, the MCP door and this app's own `/api` are all
 * middleware in front of the one server that serves the page, and this file
 * holds the deciding without holding a socket. `answer()` takes a method, a
 * path, a query and a body and returns a status and a document; `vite.config.ts`
 * adapts a node request to it in a dozen lines.
 *
 * ## What writes, as of the source editor
 *
 * Five doors change something, and every one of them demands the ticket:
 * `POST /api/paper` starts a paper where there is none; `POST /api/file` saves
 * one file of it, whole, guarded by the hash it was read at; `POST
 * /api/proposal` accepts or rejects a suggestion; `POST /api/save` commits;
 * and `POST /api/compile` — in `later`, at the foot of this file — runs a
 * LaTeX engine, which writes nothing into the project and is ticketed because
 * it runs a program. `/api/edit`, which took a byte range typed into rendered
 * prose, is gone with the view it served. The MCP door still has no tool that
 * reaches any of them.
 *
 * The essay below was written when there were two, and it is kept because the
 * conditions it lists are the ones all five still meet.
 *
 * ## There are two write paths here now, and that is the headline
 *
 * This file used to open by saying there were none. The paragraph is kept
 * rather than deleted, because the shape it refused is the shape that must not
 * come back. The program this was extracted from had `POST /api/edits`: it
 * wrote to the author's thesis on disk, guarded by an `expectedText` match — a
 * good guard — and sat behind `app.use(cors())` with no options at all. That is
 * a wide-open cross-origin policy in front of a path that mutates somebody's
 * writing: any page in any tab, on any site, could read that origin and post to
 * it.
 *
 * That paragraph then said what a write path would have to arrive with if one
 * were ever wanted — "accepting a correction to a paragraph, say". This is that
 * day: a reader can now correct a sentence in the paper they are reading, in
 * place. So here is the list it named, kept as a list because it was written as
 * a condition rather than as an aspiration:
 *
 *  - **A ticket minted per process and printed into the page.** `TICKET`,
 *    below; the protocol's `doors()` prints it into the document; every write
 *    door demands it, in the `x-module-ticket` header. It separates "this app's own page" from "something else on
 *    this machine that guessed the port", and it separates NOTHING else. It is
 *    not an authorization check, anybody who can read the page can read the
 *    ticket, and it is worth nothing at all the moment this origin becomes
 *    readable cross-origin — which is the next point.
 *  - **`storage: true` kept, so the ticket is not readable cross-origin.**
 *    There is still no `server.cors` line in `vite.config.ts` and the manifest
 *    still declares storage, so the page keeps a real origin and its own `/api`
 *    calls are ordinary same-origin requests involving no CORS at all. A sibling
 *    module demonstrated the alternative rather than arguing it: `curl -H 'Origin:
 *    https://evil.example'` against a permissive origin printed its ticket
 *    straight out of the page. This app now has a ticket, so it now has that to
 *    lose.
 *  - **A guard on the CONTENT of the write and not only on the caller.** The
 *    `expectedText` match is not carried over as such, and what replaced it is
 *    stronger: a hash of the whole file as the caller last read it, refused
 *    when it no longer matches. The argument is in `writeRange` — an edit ABOVE
 *    a range makes that range name different text, and a quote check cannot see
 *    that.
 *
 * The reads are unchanged and stay ungated, for the reason below. What is gated
 * is exactly the four doors that write: `POST /api/paper`, which starts a paper
 * where there is none, `POST /api/edit`, which replaces bytes in one that is
 * already there, `POST /api/proposal`, which answers a change somebody has
 * suggested — accepting one goes through the same `writeRange` as an edit, so
 * that door adds a decision rather than a way of writing — and `POST /api/save`,
 * which writes no bytes at all and commits the ones already there.
 *
 * ## And there is a fourth thing this file can now do to a person's machine
 *
 * It can make a git commit, in a repository this program does not own. That is
 * a bigger change than the feature sounds, and the whole of the care is in
 * `git.ts`: it commits by PATH and never the index, so what somebody else had
 * staged cannot be swept into a commit made because they accepted a typo fix;
 * it refuses, with a sentence naming what to do, rather than guessing; and it
 * never pushes, never branches, never amends, and never touches a second
 * repository. The bytes are on disk before any of it runs, so a commit that
 * fails can lose nothing.
 *
 * ## There is a tool on the MCP door that is not a read now, and it writes nothing
 *
 * `propose_edit` files a change an agent thinks ought to happen. It changes what
 * this PROCESS is holding and it does not touch a `.tex`: the paper is untouched
 * until a person looking at the change in the prose presses Accept, and Accept
 * is `POST /api/proposal`, which demands the ticket. The MCP door emits no
 * ticket and has no tool that returns one, so the two are separated by different
 * keys rather than by a flag.
 *
 * The limit of that is stated where the door is, and is worth repeating here
 * because this is the file's summary: it is not a fence between a person and an
 * agent. An agent with a shell on this machine can read the ticket out of `/app`
 * — or skip all of this and edit the file with `sed`. What it is is a guarantee
 * about the door this module OFFERS: an agent following it cannot change a paper
 * behind the back of the person reading it.
 *
 * ## Reads are not gated, and that is deliberate
 *
 * `/api/papers` and `/api/paper` answer anybody who asks on loopback. A paper
 * in this workspace is a document its author is publishing; gating a read would
 * mean an agent's `curl` needed a credential to look at a page it can already
 * open in a browser, which buys nothing and costs the thing that makes this app
 * usable from a terminal. What IS guarded is the shape of the epic name and the
 * resolved path underneath it — see the two fences in `store.ts` — because "read
 * the open epic's paper" turning into "read anything on this disk" is the real
 * hazard on a read-only server.
 *
 * ## Every door here now names a project, and none of them defaults one
 *
 * A paper lives in the project it is about, at
 * `<project>/.kehikot/paper/<epic>/`, so "which paper" is not answerable
 * without "whose". Every read takes a `project` and
 * nothing here supplies a default. The available defaults are each wrong in a
 * way that is silent: `process.cwd()` is THIS MODULE's directory; "the only
 * project that has papers" is right until there are two; a compiled-in path is
 * the line that made the program this was extracted from one person's app. The
 * environment variables this replaces were a fourth, and their failure was
 * measured rather than imagined — see the essay at the head of `store.ts`.
 *
 * The page is told which project by the host, in `kehikot.context.projectPath`,
 * and sends it with every request. An unframed page carries `?project=` in its
 * own URL, beside the `?epic=` it already had. An agent over MCP is told
 * nothing and must say, and is refused with a sentence when it does not. From
 * this file's side all three are a string in a request and none of them is
 * trusted further than `projectOf` will resolve it. This is the argument
 * a sibling module makes at the head of its own `doors.ts`, and the reason it is
 * repeated verbatim in shape is that a second module quietly reaching a
 * different conclusion is how a convention stops being one.
 *
 * The widening is worth saying out loud: this door used to read one directory
 * an operator had named in the environment, and now reads a directory named in
 * a request. That is the same posture every other module in this family already
 * has, and the fence around it is the same one — loopback, plus the fact that
 * nothing is a root unless it holds a `main.tex` where a project's own layout
 * or its own pointer file says one is. Pointing this at somebody's home
 * directory yields nothing, because a home directory is not a paper.
 */

/* ------------------------------------------------------------------ *
 * Everything that arrives, bounded before it is looked at
 *
 * Nothing here trusts its caller. The page is one caller, an agent over MCP is
 * another, and a third is whatever else is running on this machine and found
 * the port — this listens on loopback, which is a fence around the machine and
 * not around the programs on it. A string has a length before it has a meaning.
 * ------------------------------------------------------------------ */

const MAX_SLUG = 80
const MAX_PATH = 200
/** As long as a path may be, matching the protocol's own `LIMITS.PATH`. */
const MAX_PROJECT = 4096
/**
 * As much text as one edit may carry, in UTF-16 units.
 *
 * `MAX_EDIT_BYTES` is the real bound and it is measured in bytes by `whyNot`,
 * one layer down. This is the cruder cut applied before the string is looked at
 * at all, in the same spirit as every other constant here: a string has a
 * length before it has a meaning. It is deliberately generous against the byte
 * bound rather than equal to it, so that the sentence somebody reads about an
 * over-long edit is the one written for that, and not a silent truncation.
 */
const MAX_TEXT = MAX_EDIT_BYTES

/**
 * As long as the sentence beside a suggested change may be.
 *
 * It is drawn in a floating control over a paper that is read at 220 pixels, so
 * the real constraint is not memory — it is that anything longer than this is
 * not a sentence, and a paragraph of reasoning covering the paragraph it is
 * about is worse than no reasoning at all. Clipped rather than refused, unlike
 * the text of the edit itself: a clipped explanation is still the explanation,
 * while a clipped replacement is a DIFFERENT replacement, silently.
 */
const MAX_WHY = 240

/**
 * The write ticket, minted once per process.
 *
 * ## What it is for, and the much longer list of what it is not
 *
 * It says "this request came from the page this process served". That is all.
 * It is printed into the document by the protocol's `doors()`, so anything that can
 * READ the page can read it, and it therefore proves nothing about who the
 * person at the keyboard is, what they are allowed to change, or whether they
 * meant it. A sibling module mints one and is careful to write the same sentence beside
 * it, and the sentence is worth repeating rather than referring to, because a
 * ticket is exactly the kind of thing a later reader assumes is an
 * authorization check.
 *
 * What it actually excludes is narrow and real: this server listens on
 * loopback, which is a fence around the MACHINE and not around the programs on
 * it, so any process here can find the port and post to it. Reads are ungated
 * on purpose — a paper is a document its author is publishing — but a write is
 * different in kind, and something that guessed 7870 should not be able to
 * rewrite a thesis by accident.
 *
 * It is only worth having while this origin is unreadable from other pages,
 * which is what `storage: true` and the absent `server.cors` line buy. See the
 * head of this file.
 *
 * Per process, and never written down. A ticket in a file is a ticket that
 * outlives the process that minted it and can be replayed against the next one.
 */
export const TICKET = mintTicket()

/**
 * What this process is built from, established once so it is one identity for
 * the life of the process. `doors()` says it in the manifest, in the health
 * check's answer, in the page, and as a stamp on every answer — which is how a
 * page with a paper open tells that the server answering it is no longer the
 * one that served it, before a save is refused for its ticket.
 */
export const BUILD = establishBuild({ version: VERSION, dir: import.meta.dirname })

/**
 * The most a request body may be.
 *
 * Bounded, because the caller is whatever on this machine found the port —
 * loopback is a fence around the machine and not around the programs on it —
 * and a handler that reads until the socket closes is a handler that can be
 * asked to read forever. Six megabytes, because the largest body this app
 * reads is a whole `.tex` file being saved. Past it `doors()` answers 413 and
 * `answer` is never called.
 */
export const MAX_BODY_BYTES = 6_000_000

/**
 * The refusal for a write that did not carry this process's ticket, or `null`
 * when it did.
 *
 * The ticket rides in the header every module uses, `x-module-ticket`, and the
 * comparison and the refusal are the protocol's: the 403 is marked, so the
 * page's own `ask` can tell "this page is older than its server" from any
 * other refusal, and reload itself rather than leave somebody typing into a
 * page that can no longer save.
 */
const unticketed = (ticket: string | null | undefined): Reply | null => refuseTicket(ticket, TICKET, NO_TICKET)

/**
 * What it is told.
 *
 * A 403 and a sentence naming what is missing rather than a bare refusal,
 * because the caller who hits this is almost always a person's own script or a
 * page served by a stale process — and "no ticket" is a thing they can act on,
 * unlike "forbidden".
 */
const NO_TICKET =
  'A write here has to carry this process’s ticket, which is printed into the page it serves. Reload the page — '
  + 'a ticket from an earlier run of this server is not this one.'

function str(value: unknown, max: number): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value).slice(0, max)
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, max)
}

/**
 * A status and a document: the protocol's `Reply`. Nothing here writes bytes;
 * `doors()` does that.
 *
 * `raw` is the one non-JSON answer this app has — an image, or the PDF. It is a
 * separate field rather than a `body` that is sometimes bytes so that nothing
 * can serve an image as `application/json` or a refusal as `image/png` by
 * forgetting a branch: a refusal here is still an ordinary JSON `body`, and
 * `raw` is present only when there really are bytes.
 */
export type Reply = DoorReply

/**
 * Bytes, with the content type to send them under and the three headers that
 * go with every one of them.
 *
 * The type comes from `store.ts`'s extension table and never from the bytes.
 * `nosniff` and a `default-src 'none'` policy ride along because a browser
 * that decides for itself what these bytes are would undo that on its own.
 *
 * The empty `cache-control` sends none. `doors()` answers everything
 * `no-store` unless the reply says otherwise, and that is right for a JSON
 * answer and wrong for these: the PDF's address carries the build it came from
 * precisely so the browser may keep it, and before `doors()` these went out
 * with no cache header at all — as they do again.
 */
const bytes = (binary: { bytes: Uint8Array; type: string }): Reply => ({
  status: 200,
  body: null,
  raw: binary,
  headers: {
    'cache-control': '',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
  },
})

const ok = (body: unknown): Reply => ({ status: 200, body })
const bad = (why: string, status = 400): Reply => ({ status, body: { ok: false, error: why } })

/**
 * The sentence this app says when nobody has said which project.
 *
 * One string, used by the page, by `/api/papers` and by every MCP tool, because
 * a person reading it in a terminal and a person reading it in a container are
 * looking at the same problem and should be given the same instruction. It says
 * what to do rather than that something is missing: "no project" is a fact
 * somebody can do nothing with.
 *
 * It replaced a sentence naming three environment variables, and the change is
 * the whole of this pass in one paragraph — where a paper is is a fact about a
 * project, not about a shell.
 */
const NOWHERE =
  'No project is open, so there is nowhere to look for a paper. A paper lives in the project it is about: ' +
  `${PAPERS_AT}/<epic>/${MAIN}, in the project the canvas is standing in. Open a ` +
  'project on the canvas, or pass one — `project` on the MCP door, `?project=` in this page’s own URL.'

/**
 * What to say about a project that is open and holds no paper for an epic.
 *
 * Two different sentences, because they are two different things to do next.
 * A project with a `.kehikot/paper/` in it is one this app understands and
 * simply has no paper for THIS epic — write one, or accept that this epic is
 * not about a paper. A project without that folder has never held a paper at
 * all, and the answer is where papers go rather than which file is missing.
 *
 * The distinction is the same one `/api/papers` has always drawn between "there
 * are no papers here" and "nobody said where to look": an app that offers one
 * sentence for both has told somebody the opposite of the truth half the time.
 */
/**
 * What to tell the reader about a commit that was attempted, in one sentence.
 *
 * Empty for the ordinary case where a commit was made and nothing needs saying
 * — no, deliberately NOT empty: it says the short sha. A change that quietly
 * enters somebody's git history without the page saying so is the shape of
 * surprise this whole feature has to avoid, and `git log` afterwards should
 * never be the first a person hears of a commit made in their repository.
 *
 * `clean` is silent on the accept path only because it cannot happen there —
 * `writeRange` refuses an edit that changes nothing — and says so on the Save
 * path, where pressing a button with nothing to save is an ordinary thing to
 * do and deserves an answer rather than a button that appears not to work.
 */
function aboutCommit(made: Committed | Standing): string {
  if (made.at === 'committed') return made.sha ? `Committed as ${made.sha}.` : 'Committed.'
  if (made.at === 'clean') return 'Nothing has changed since the last commit.'
  /* Silent, and that is the point of the state existing — see `Standing`. A
     paper in a plain folder is not a paper with a problem. */
  if (made.at === 'nogit') return ''
  if (made.at === 'ready') return ''
  return made.why
}

function noPaper(epic: string | null, project: string): string {
  /*
   * Two sentences, and the whole job of having two is that they are different.
   *
   * A project that keeps papers and has none for this epic is one situation; a
   * project that has never held a paper at all is another, and what a person
   * does next is different in each. The bug worth remembering is not that the
   * sentences were wrong, it is that `keepsPapers` used to answer for the wrong
   * folder — it asked whether `.kehikot/` existed, which it does in any project
   * where another module has ever saved anything — so a project with no papers
   * got the sentence written for a project with papers.
   *
   * It is written for a person reading it in a container. This is not a log
   * line: it goes on screen, under a heading, in the space the paper would have
   * been, and it was previously terse enough to read as one — which is what
   * `no paper for "tables-declare-themselves" in /Users/…/hippos-portal` is.
   */
  if (epic === null) {
    return keepsPapers(project)
      ? 'This project keeps papers, and has none in it yet.'
      : 'This project keeps no papers yet.'
  }
  /* One sentence, because the answer to "why not" is a PATH and the path is
     `where` on this refusal. It used to be a paragraph explaining the
     convention — where papers live, that nothing needs configuring — which is
     the wrong answer to the question somebody is asking, and it read as prose
     in the space a paper would have been. */
  return `This epic has no paper yet. There is no ${MAIN} where one would go.`
}

/**
 * The project a caller named, resolved — or a refusal saying to name one.
 *
 * Refused rather than defaulted, for the reasons at the head of this file. The
 * two failures are answered with the same sentence on purpose: "you did not say
 * which project" and "the project you named is not a folder on this machine"
 * are distinguishable by a caller who can already look at the disk, and this
 * door will not be the thing that tells them which of two paths exists.
 */
function projectArg(value: unknown): { project: string } | { error: string } {
  const project = projectOf(str(value, MAX_PROJECT))
  return project === null ? { error: NOWHERE } : { project }
}

/* ------------------------------------------------------------------ *
 * The MCP door
 * ------------------------------------------------------------------ */

interface ToolCall {
  (args: Record<string, unknown>): string
}

/**
 * The `project` argument, spelled once for all three tools.
 *
 * It is required on every one of them, and the description says what a host
 * would put in `kehikot.context.projectPath` because that is the string an
 * agent is most likely to be able to find. A tool whose project were optional
 * would be a tool with a default, and the head of this file is about why there
 * is no default that is not silently wrong.
 */
const PROJECT_ARG = {
  type: 'string',
  description: 'Absolute path of the project folder — the same path a host puts in kehikot.context.projectPath',
}

/**
 * What an agent can do to the papers, which is read them.
 *
 * Three tools and no fourth. The program this was extracted from had eleven,
 * and seven of those wrote: `apply_edit`, `revert_edit`, the work queue, the
 * notice thread. They are not here, and the omission is the point of the
 * extraction rather than an unfinished part of it — an agent editing a paper
 * should be editing the `.tex` file with the tools it already has, in a
 * repository with a history, not through an HTTP door that keeps its own undo
 * table because "there is no git in the thesis directory". There is git in this
 * one.
 *
 * `read_source` exists alongside `read_paper` because the two answer different
 * questions and collapsing them would make one of the answers a lie. Prose is
 * what the paper SAYS; source is what an agent has to see before it changes a
 * sentence, since the rendering deliberately drops `\label`, collapses the
 * preamble and expands the paper's own macros. An agent handed only the prose
 * and asked to edit would be guessing at markup it had never been shown.
 */
/**
 * What each tool says about its effect, so that a caller need not ask a person
 * before running one that only reads. Every tool here reads, except
 * `propose_edit` — and that one writes a suggestion beside the paper and never
 * the paper: nothing is deleted or overwritten, a second identical call files
 * a second suggestion, and nothing leaves this machine.
 */
const WRITES = new Set(['propose_edit', 'revise_edit', 'withdraw_edit', 'explain_change'])
/* Overwriting or removing the agent's OWN pending suggestion is destructive in
   the `toolEffect` sense: the earlier text is gone. Neither touches a paper. */
const DESTRUCTIVE = new Set(['revise_edit', 'withdraw_edit', 'explain_change'])
function annotationsOf(name: string): { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean } {
  const reads = !WRITES.has(name)
  return { readOnlyHint: reads, destructiveHint: DESTRUCTIVE.has(name), idempotentHint: reads || name === 'withdraw_edit' || name === 'explain_change', openWorldHint: false }
}

/** The `deletes` argument: only an explicit true, whichever way a client spells a boolean. */
const meansDeletes = (value: unknown): boolean => value === true || value === 'true'

const DELETES_ARG = {
  type: 'boolean',
  description:
    'Optional. Say true only when you mean to delete text your earlier version of this suggestion left in place. '
    + 'Without it such a revision is refused, and the refusal lists what would go.',
}

/** What a revision would take away, as the refusal and the taken revision both say it. */
function lostSaid(lost: Lost): string {
  const what = lost.text.length ? `: ${lost.text.map((one) => JSON.stringify(one)).join(', ')}` : ''
  return `${what}${lost.braces ? `${what ? '; and it' : ': it'} leaves a brace { or } unbalanced` : ''}`
}

/**
 * Why a revision is not taken: it would delete what the version before it kept.
 * Carries that version whole, because the mistake this answers is having seen
 * only the part of it that differs (#90).
 */
function notRevised(lost: Lost, earlier: { find: string; replace: string }, change: string): string {
  return [
    `Not revised. replace takes the place of the WHOLE find text, and this one would also delete text the suggestion `
      + `so far leaves in the paper${lostSaid(lost)}.`,
    'Nothing has changed: the suggestion waits as it was. In full (JSON strings) it is',
    `  find: ${JSON.stringify(earlier.find)}`,
    `  replace: ${JSON.stringify(earlier.replace)}`,
    'Send the whole passage with your new words in it. If you do mean to delete that text (or to reword or move it), send the same call with deletes: true.',
    `What this call would have made of it. ${change}`,
  ].join('\n')
}

/**
 * `propose_edit { text }`: the whole file as the agent suggests it, filed as the places that differ
 * (`piecesOf`, `latex/whole.ts`), each through the same path a find and replace takes. Every place is
 * checked before anything is filed, and only then are the filer's own pending suggestions on that file
 * (in that group, or in none) withdrawn: the new text is their revision, and a revision made of the
 * whole file cannot lose what it leaves alone.
 */
const MAX_WHOLE = 5_000_000
function proposeWhole(args: Record<string, unknown>, project: string, epic: string, file: string, source: string): string {
  const text = args.text as string
  if (text.length > MAX_WHOLE) return `That file is longer than ${MAX_WHOLE.toLocaleString('en')} characters. Edit the .tex directly with your own file tools: Paper shows every changed passage for review.`
  if (text.includes('\0')) return 'That text holds a NUL byte, which a .tex file does not.'
  if (!str(args.why, MAX_WHY)) return 'A suggestion has to say why, in a sentence. The reader sees it beside the change.'
  if (!source.length) return `${file} is empty, so there is nothing to quote: give find and replace for a file that has text, or write it directly.`
  const pieces = piecesOf(source, text)
  for (const piece of pieces) {
    const worked = propose(source, piece.find, piece.replace)
    if ('why' in worked) return `Nothing was filed: one place could not be measured (${worked.why})`
    if (piece.find.length > MAX_TEXT || piece.replace.length > MAX_TEXT) {
      return `Nothing was filed: one place is longer than ${MAX_TEXT.toLocaleString('en')} characters. Edit the .tex directly with your own file tools; Paper shows it for review.`
    }
  }
  const filer = str(args.agent, 60) || 'an agent'
  const group = str(args.group, 60)
  const earlier = pendingFor(project, epic).filter((p) => p.file === file && p.by === filer && (group ? p.group === group : !p.group))
  for (const one of earlier) settle(project, epic, one.id, 'withdrawn')
  const replaced = earlier.length ? ` It replaces your ${earlier.length === 1 ? 'pending suggestion' : `${earlier.length} pending suggestions`} on ${file} (${earlier.map((p) => p.id).join(', ')}), now withdrawn.` : ''
  if (!pieces.length) return `That text is ${file} as it is: nothing differs, so nothing was filed.${replaced}`
  const each = pieces.map((piece) => TOOLS.propose_edit!.run({ ...args, text: undefined, find: piece.find, replace: piece.replace }))
  return [
    `Paper compared your text with ${file} as it is: ${pieces.length === 1 ? 'one place differs' : `${pieces.length} places differ`}, each filed below${group ? ` in group "${group}"` : ', each answered on its own'}.${replaced}`,
    ...each,
  ].join('\n\n')
}

/** `propose_edit` once its file is known and read: the suggestion checked and filed, or why not. */
function proposeChecked(args: Record<string, unknown>, project: string, epic: string, file: string, source: string, paper: Paper): string {
  const was = paper.hashes[file]
  /* Unreachable while `readSource` and `readPaper` agree about which files
     a paper has, and checked because the alternative to a hash is a
     proposal that can never be applied — the door would answer it as
     staleness, which is a true sentence about the wrong problem. */
  if (!was) return `This program could not measure ${file}, so a suggestion about it could not be filed.`

  /* The whole file as the agent suggests it (#90): Paper finds what differs and files each place. */
  if (typeof args.text === 'string') {
    if (typeof args.find === 'string' || typeof args.replace === 'string') {
      return 'Give either text, the whole file as you suggest it, or find and replace, not both.'
    }
    return proposeWhole(args, project, epic, file, source)
  }

  /* Not trimmed. `str` trims, and a proposal about text ending in a space —
     which is most of them, because prose is words separated by spaces — has
     to name that space or it names something else. This is the one place in
     this file where the caller's whitespace is load-bearing. */
  const find = typeof args.find === 'string' ? args.find : ''
  const replace = typeof args.replace === 'string' ? args.replace : ''
  /* Said plainly rather than clipped: a clipped quote is a different quote. */
  if (find.length > MAX_TEXT || replace.length > MAX_TEXT) {
    return (
      `That text is longer than ${MAX_TEXT.toLocaleString('en')} characters, which is as much as one suggestion carries. `
      + 'Edit the .tex directly with your own file tools: Paper shows every changed passage to the author for '
      + 'review, and explain_change attaches your reason to it.'
    )
  }
  const why = str(args.why, MAX_WHY)
  if (!why) return 'A suggestion has to say why, in a sentence. The reader sees it beside the change.'

  /* No fence on WHAT the text is, and there used to be one: anything
     holding a LaTeX special character was refused, because a suggestion
     was drawn into rendered prose and a change to `\autocite{jones}` had
     nowhere to be drawn. It is drawn as a diff of the source now, so the
     person sees exactly the bytes that would change. What remains is the
     one thing no `.tex` holds. */
  if (find.includes('\0') || replace.includes('\0')) return 'That text holds a NUL byte, which a .tex file does not.'

  const worked = propose(source, find, replace)
  if ('why' in worked) return worked.why

  const group = str(args.group, 60)
  const first = source.indexOf(find)
  const window = { from: bytesOf(source.slice(0, first)), to: bytesOf(source.slice(0, first + find.length)) }
  const touching = overlaps(project, epic, { file, from: worked.from, to: worked.to, window, find }, (p) => {
    /* Where the other suggestion's quoted passage sits in the file now. */
    if (!p.asked) return null
    const at = source.indexOf(p.asked.find)
    return at === -1 ? null : { from: bytesOf(source.slice(0, at)), to: bytesOf(source.slice(0, at + p.asked.find.length)) }
  })
  if (group) {
    const mates = pendingFor(project, epic).filter((p) => p.group === group)
    if (mates.some((p) => p.file !== file)) {
      return `Group "${group}" already has a suggestion in another file. A group lives in one file, so it can be applied in one atomic write.`
    }
    const clash = touching.find((t) => t.conflict && mates.some((p) => p.id === t.id))
    if (clash) {
      return `That change covers the same words as ${clash.id}, which is in group "${group}", so the group could never apply as a whole. Revise that one instead.`
    }
    const run = runsTogether([...mates.map((p) => ({ ...p, passage: passageOf(p) })), { ...worked, passage: window }])
    if (run) return runTogetherSaid(group, run)
  }
  return fileSuggestion({ args, project, epic, file, source, was, find, replace, why, worked, group, first, touching })
}

interface Suggestion {
  args: Record<string, unknown>
  project: string
  epic: string
  file: string
  source: string
  was: string
  find: string
  replace: string
  why: string
  worked: Exclude<ReturnType<typeof propose>, { why: string }>
  group: string
  first: number
  touching: ReturnType<typeof overlaps>
}

function fileSuggestion(suggestion: Suggestion): string {
  const { args, project, epic, file, source, was, find, replace, why, worked, group, first, touching } = suggestion
  const issued = mintToken()
  const filer = str(args.agent, 60) || 'an agent'

  /* One passage, one review item. The same filer saying it again about
     words it already has pending is revising that suggestion, whether or
     not it has the tool for it: an agent whose tool list was fixed before
     revise_edit existed only has this one. "Same filer" is the name given
     in `agent`, and with none the anonymous family — this door sees no
     session, so that is the finest identity it has. A suggestion in a
     group is not folded into. */
  const own = touching.flatMap((t) => {
    const p = proposalById(project, epic, t.id)
    return p && p.by === filer && !p.group && !group && (t.conflict || p.asked?.find === find) ? [p] : []
  })
  if (own.length) {
    const [lead, ...extra] = own
    /* Said again with less: what its own pending versions leave in the paper stays there, unless it says
       otherwise. Other words in the place of words are what saying it again is for, and go through. */
    const lost = lostByFolding(source, was, own, { find, replace, first })
    if (lost && (lost.shrinks || lost.braces) && !meansDeletes(args.deletes)) {
      return notRevised(lost, lead!.asked ?? { find: lead!.was_text, replace: lead!.text }, changeSaid(file, source, find, replace))
    }
    const revised = reviseByFiler(
      project,
      epic,
      lead!.id,
      { from: worked.from, to: worked.to, text: worked.text, was_text: worked.was_text, was, why, asked: { find, replace } },
      issued.hash,
    )
    if (revised) {
      measured(revised, source)
      rememberFiler(revised.id, askingPlace)
      /* Others of its own over the same words are what this one supersedes. */
      for (const one of extra) settle(project, epic, one.id, 'withdrawn')
      const compiles = filedCheck(project, epic, revised.id)
      return [
        `Revised ${revised.id} (was pending): your new suggestion touched words your earlier one already covered, so it replaced that one `
          + `instead of standing beside it (revision ${revised.revisions}). Same filer: ${filer === 'an agent' ? 'no agent name given, so every caller without one counts as one filer' : `agent "${filer}"`}.`,
        ...(lost ? [`It also deletes text your earlier version left in place${lostSaid(lost)}.`] : []),
        changeSaid(file, source, find, replace),
        `Revision token: ${issued.token}`,
        'Keep that token. The earlier one still works as well. Nothing is written until the person accepts it.',
        ...compiles,
      ].join('\n')
    }
  }
  return fileNewSuggestion(suggestion, filer, issued)
}

function fileNewSuggestion(suggestion: Suggestion, filer: string, issued: ReturnType<typeof mintToken>): string {
  const { project, epic, file, source, was, find, replace, why, worked, group, touching } = suggestion
  const filed = keep(project, epic, {
    file,
    from: worked.from,
    to: worked.to,
    text: worked.text,
    was_text: worked.was_text,
    was,
    why,
    by: filer,
    /* Kept so the suggestion can be measured again if the file changes
       under it before anybody answers — see `refile`. */
    asked: { find, replace },
    tokenHash: issued.hash,
    ...(group ? { group } : {}),
  })
  if (!filed.ok) return filed.why
  measured(filed.proposal, source)
  rememberFiler(filed.proposal.id, askingPlace)
  const lines = [
    `Filed as ${filed.proposal.id}. It is shown in the source where it sits, and nothing is written until the `
      + 'person accepts it. Nothing on this door can accept it for them.',
    `Revision token: ${issued.token}`,
    'Keep that token. revise_edit and withdraw_edit need it, it is shown nowhere else and cannot be recovered. '
      + 'To change this suggestion while it is pending, revise it rather than filing a second one.',
  ]
  for (const t of touching) {
    lines.push(
      t.conflict
        ? `Overlaps ${t.id}: it covers some of the same words, so only one of the two can apply — accepting one drops the other. Both are pending; nothing was superseded. If ${t.id} is yours, revise_edit it instead.`
        : `Shares a passage with ${t.id}: you quoted overlapping text, but the two change different words, so both are pending. Once one is accepted the other applies only where its whole quote is still in the file once; otherwise it is kept as out of date. If you meant this to replace ${t.id}, revise_edit it instead.`,
    )
  }
  lines.splice(1, 0, changeSaid(file, source, find, replace))
  if (group) lines.push(`Group "${group}": the reader answers every suggestion in the group together.`)
  lines.push(...filedCheck(project, epic, filed.proposal.id))
  return lines.join('\n')
}

/**
 * What git is asked about for a paper: its own folders that are there, relative to its root — on the tree,
 * each space's paper folder and none of the other modules' files beside them. Undefined for a paper that is
 * the whole of its folder (an epic's), whose folder is the scope.
 */
function scopeOf(epic: string, project: string | null): string[] | undefined {
  const at = paperAt(epic, project)
  const folders = at ? at.layout.folders.filter((folder) => folder && existsSync(join(at.dir, folder))) : []
  return folders.length ? folders : undefined
}

/**
 * The blocks of a paper a call is about: on the tree of spaces, those of the space it names and every space
 * under it (`filesOfSpace`; `answer` resolved `space` to ids); Root, or a paper of an epic, all of them.
 */
function inSpace(paper: { blocks: readonly PlacedBlock[]; files: readonly string[] }, space: unknown): readonly PlacedBlock[] {
  if (!Array.isArray(space) || !space.length) return paper.blocks
  const files = new Set(filesOfSpace(paper.files, space as string[]))
  return paper.blocks.filter((block) => files.has(block.file))
}

const TOOLS: Record<string, { description: string; schema: object; run: ToolCall }> = {
  list_papers: {
    description:
      'Every epic in one project that has a paper, with the title the paper gives itself and how many .tex ' +
      'files it is assembled from. Start here — an epic with no paper is simply absent from this list, which ' +
      'is not the same as an epic that does not exist. Papers are per project: this lists the one you name and ' +
      'has no way to ask about any other.',
    schema: { type: 'object', properties: { project: PROJECT_ARG }, required: ['project'] },
    run(args) {
      const named = projectArg(args.project)
      if ('error' in named) return named.error
      const all = listPapers(named.project)
      if (!all.length) return noPaper(null, named.project)
      return all.map((p) => `${p.epic}\t${p.files} file(s)\t${p.title ?? '(no \\title)'}`).join('\n')
    },
  },

  read_paper: {
    description:
      'One epic\'s paper as prose, in reading order, with its \\include chapters folded in where they belong. ' +
      'Headings are marked with the number of hashes matching their depth. This is what a reader sees; it is ' +
      'NOT the source, and the markup that was dropped to produce it cannot be recovered from it. Use ' +
      'read_source before editing.',
    schema: {
      type: 'object',
      properties: { project: PROJECT_ARG, epic: { type: 'string', description: 'e.g. modes-are-modules. Not needed on the tree of spaces, where the project has one paper.' }, ...spaceArgument },
      required: ['project'],
    },
    run(args) {
      const epic = str(args.epic, MAX_SLUG)
      if (!isEpic(epic)) return 'that is not an epic name'
      const named = projectArg(args.project)
      if ('error' in named) return named.error
      const paper = readPaper(epic, named.project)
      if (!paper) {
        const known = listPapers(named.project).map((p) => p.epic).join(', ')
        return known ? `no paper for "${epic}" there. Known: ${known}` : noPaper(epic, named.project)
      }
      const lines: string[] = [`# ${paper.title ?? paper.epic}`, '']
      for (const block of inSpace(paper, args.space)) {
        if (block.kind === 'heading') {
          lines.push('', `${'#'.repeat(Math.min(6, block.level + 1))} ${text(block.segments)}`, '')
        } else if (block.kind === 'paragraph') {
          lines.push(text(block.segments))
        } else if (block.kind === 'list') {
          for (const item of block.items) lines.push(`  - ${text(item)}`)
        } else if (block.kind === 'equation') {
          lines.push(`    ${block.latex}`)
        } else if (block.kind === 'verbatim') {
          lines.push('```', block.raw, '```')
        } else if (block.kind === 'table') {
          lines.push(`[table${block.label ? ` ${block.label}` : ''}] ${text(block.caption)}`)
        } else if (block.kind === 'figure') {
          lines.push(`[figure ${block.graphics.join(', ')}] ${text(block.caption)}`)
        }
        /* comment, preamble, structure and unknown blocks are left out on
           purpose. They are real source and they are not the argument, and an
           agent asked to summarise a paper should not have to skip past a
           `fontspec` invocation to find the first sentence. `read_source` is
           where every byte is available. */
      }
      return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
    },
  },

  /**
   * The headings, with where each section spans, for linking to one.
   *
   * The path is relative to the PROJECT (`.kehikot/paper/<epic>/chapters/x.tex`)
   * rather than to the paper, because the reader of this is another module's
   * agent, which knows the project and not where this module keeps papers.
   * The title is the same string `passage.section` carries, from the same
   * function, so a link written from this list matches what the page publishes.
   */
  list_sections: {
    description:
      'Every heading of one epic\'s paper, in document order, as JSON: [{path, title, level, from, to}]. path is ' +
      'relative to the project folder; from/to are the section\'s byte span in that file, up to the next heading. ' +
      'Link to a section by path and title — the title survives edits that move the bytes.',
    schema: {
      type: 'object',
      properties: { project: PROJECT_ARG, epic: { type: 'string', description: 'e.g. modes-are-modules. Not needed on the tree of spaces, where the project has one paper.' }, ...spaceArgument },
      required: ['project'],
    },
    run(args) {
      const epic = str(args.epic, MAX_SLUG)
      if (!isEpic(epic)) return 'that is not an epic name'
      const named = projectArg(args.project)
      if ('error' in named) return named.error
      const paper = readPaper(epic, named.project)
      if (!paper) {
        const known = listPapers(named.project).map((p) => p.epic).join(', ')
        return known ? `no paper for "${epic}" there. Known: ${known}` : noPaper(epic, named.project)
      }
      const sections = inSpace(paper, args.space).flatMap((block) => {
        if (block.kind !== 'heading') return []
        const { from, to } = spanOf(paper.blocks, block)
        return [{ path: relative(named.project, join(paper.dir, block.file)), title: text(block.segments), level: block.level, from, to }]
      })
      return JSON.stringify(sections, null, 2)
    },
  },

  read_source: {
    description:
      'The raw .tex of one file of one paper, exactly as it is on disk. The file must be one the paper itself ' +
      'names — main.tex, or something it \\includes — so this cannot be used to read a scratch file lying ' +
      'beside the paper. Read this before proposing an edit; the prose view drops \\label, folds the preamble ' +
      'away and expands the paper\'s own macros.',
    schema: {
      type: 'object',
      properties: {
        project: PROJECT_ARG,
        epic: { type: 'string' },
        file: { type: 'string', description: 'e.g. main.tex or chapters/wire.tex. Defaults to main.tex.' },
      },
      required: ['project'],
    },
    run(args) {
      const epic = str(args.epic, MAX_SLUG)
      if (!isEpic(epic)) return 'that is not an epic name'
      const named = projectArg(args.project)
      if ('error' in named) return named.error
      const paper = readPaper(epic, named.project)
      if (!paper) return noPaper(epic, named.project)
      const file = str(args.file, MAX_PATH) || paper.files[0] || MAIN
      const source = readSource(epic, file, named.project)
      if (source === null) {
        return `"${epic}" does not name a file called "${file}". It is made of: ${filesOf(paper).join(', ')}`
      }
      return source
    },
  },

  /**
   * Suggest a change to the prose, for the person reading the paper to answer.
   *
   * ## This is the only tool here that is not a read, and it still writes nothing
   *
   * The distinction is the whole feature. Nothing on this door can change a
   * `.tex` file. This one files a suggestion in the server's memory; the paper
   * on disk is untouched, and stays untouched until a person looks at the
   * change drawn into the prose they are reading and presses Accept. There is
   * no tool here that presses it, and there is no argument to this one that
   * skips it — see the essay on `/api/proposal`, which is where applying
   * happens and which demands a ticket this door never emits.
   *
   * ## Text rather than byte offsets, and that is not a convenience
   *
   * See `propose` in `latex/propose.ts`. The short version: an agent counting
   * UTF-8 bytes by hand to name a range is an agent whose off-by-four does not
   * fail — it splices a correction into the middle of the wrong word and passes
   * every check this door makes, because the range is real and holds no markup.
   * Naming the text moves the counting to the side that holds the bytes.
   *
   * ## What it refuses, and the rule that is STRICTER here than at the door
   *
   * `whyNot` on what would go there, which is the same function the typed
   * correction runs, for the same reasons — and applied at PROPOSE time rather
   * than at accept time, because a suggestion that could never be applied is
   * not worth putting in front of somebody, and refusing it now tells the agent
   * about it while it is still holding the context.
   *
   * `sourceRefuses` on the whole of `find`, and this is the part that is
   * deliberately stricter than `writeRange`'s version of the same check. The
   * write path applies it to the bytes actually being replaced, which is the
   * right rule there. Here the range is NARROWED before it is stored, and the
   * two come apart in a way that is easy to miss and was caught by a test:
   * `\autocite{jones}` becoming `\autocite{smith}` narrows to `jones` becoming
   * `smith`, and neither of those holds a LaTeX special. The bytes are safe to
   * write. The proposal is still wrong to accept, for a reason that has nothing
   * to do with safety — those five characters render as part of `[jones]`, so
   * `renderedRange` cannot honestly draw a change to them, and a suggestion this
   * page cannot draw is a suggestion sitting in a list that the person is being
   * asked to approve without seeing. The whole promise of this feature is that
   * you look at the change before you answer it.
   *
   * So the rule is about the window the agent QUOTED and not only about the
   * bytes it resolved to: name prose, and the narrowed range inside it is prose
   * too. It over-refuses in one shape — `50\% escape` becoming `90\% escape`
   * narrows to `5` becoming `9`, which is perfectly drawable — and the cost of
   * that is one sentence to the agent telling it to quote `a 50` instead. That
   * is a better trade than a rule with an exception in it.
   *
   * The consequence worth naming is that this door cannot touch a citation, a
   * reference, an escape or a comment. Changing one of those means editing the
   * `.tex` with the tools you already have, which is what this module has
   * always said and still says.
   */
  propose_edit: {
    description:
      'Suggest a change to a paper, for the person working on it to accept or reject. This does NOT edit the file: '
      + 'it puts the change in front of them in the .tex, where it stands — the words that leave struck through, the '
      + 'words that come after them, the rest of the passage plain, your reason beside it — with Accept and Decline, '
      + 'and the file is untouched until they accept. Paper works out which words differ from find and replace. Name '
      + 'the text to replace rather than a byte range, and give enough of it to be unique in the file: the exact '
      + 'source, as read_source shows it, including the line break if it wraps. It is source, so LaTeX markup is '
      + 'welcome on both sides — a citation, a label, a table row. replace takes the place of ALL of find, so whatever '
      + 'of find is not in replace is deleted; the answer shows the resulting change, with everything removed named: '
      + 'read it, and revise at once if it removes what you did not mean. Keep one suggestion to one change a person can '
      + 'judge at a glance; several small ones are answered faster than one large one. A suggestion the person '
      + 'declined may carry their reason, shown by list_proposals: read it before proposing the same change again. '
      + 'The paper is compiled with your suggestion in it, in a scratch copy and in the background, and the person is '
      + 'told beside Accept whether it compiles. The answer says so only when it is known already; list_proposals '
      + 'says it once it is (compiles: …): revise one that does not. '
      + 'When the person has answered all your suggestions on a file, your session is sent one summary of what '
      + 'they decided, with their reasons, rather than a message per decision. '
      + 'Instead of find and replace you may send text: the WHOLE file as you suggest it. Paper compares it with the '
      + 'file as it is and files each place that differs as its own suggestion (with group, as one group), every '
      + 'removed word shown; what you leave as it is cannot be lost. To revise, send the whole file again: it '
      + 'replaces your pending suggestions on that file (same agent name, same group or none).',
    schema: {
      type: 'object',
      properties: {
        project: PROJECT_ARG,
        epic: { type: 'string', description: 'e.g. modes-are-modules' },
        file: { type: 'string', description: 'e.g. main.tex or chapters/wire.tex. Defaults to main.tex.' },
        find: { type: 'string', description: 'The exact text to replace. Must appear exactly once in that file.' },
        replace: { type: 'string', description: 'What goes there, for the whole of find: repeat what stays. Empty deletes it.' },
        text: {
          type: 'string',
          description: 'Instead of find and replace: the whole file as you suggest it, as read_source shows it with your changes made. Paper files what differs.',
        },
        deletes: DELETES_ARG,
        why: { type: 'string', description: 'One sentence the reader sees beside the change, saying why.' },
        agent: {
          type: 'string',
          description:
            'Optional. A name for you, the same on every call (an agent name, a session id). A new suggestion over '
            + 'words you already have a pending suggestion on REVISES that one rather than filing a second; with no '
            + 'name, every caller without one is taken to be the same filer. A different name is a different filer: '
            + 'the person then sees both versions as one item and picks.',
        },
        group: {
          type: 'string',
          description:
            'Optional. Suggestions filed with the same group id are taken together: the reader accepts or rejects '
            + 'them as one, and they apply all or none. Use it for a move (an insertion and a deletion). A group '
            + 'lives in one file.',
        },
      },
      required: ['project', 'why'],
    },
    run(args) {
      const epic = str(args.epic, MAX_SLUG)
      if (!isEpic(epic)) return 'that is not an epic name'
      const named = projectArg(args.project)
      if ('error' in named) return named.error
      const paper = readPaper(epic, named.project)
      if (!paper) return noPaper(epic, named.project)
      const file = str(args.file, MAX_PATH) || paper.files[0] || MAIN
      const source = readSource(epic, file, named.project)
      if (source === null) {
        return `"${epic}" does not name a file called "${file}". It is made of: ${filesOf(paper).join(', ')}`
      }
      /* A package goes in the preamble: said beside whatever the suggestion comes to. */
      const loads = packageSaid(paper, file, typeof args.text === 'string' ? source : str(args.find, 1_000_000), typeof args.text === 'string' ? args.text : str(args.replace, 1_000_000))
      if (loads) return `${proposeChecked(args, named.project, epic, file, source, paper)}\n\n${loads}`
      return proposeChecked(args, named.project, epic, file, source, paper)
    },
  },

  /**
   * Change the words or the reason of a suggestion YOU filed, while it waits.
   *
   * The boundary of this door is unchanged: this touches only a pending
   * suggestion, proves it is the filer's by the token `propose_edit` returned,
   * and cannot accept anything. The paper on disk is never opened for writing.
   */
  revise_edit: {
    description:
      'Revise a suggestion you filed with propose_edit, while it is still pending: new replace text and/or a new '
      + 'why, keeping its id. Needs the revision token propose_edit returned. The find text is fixed — a different '
      + 'find is a new suggestion. replace takes the place of the WHOLE find you filed, not of the words that were '
      + 'shown as changed: start from the stored find and replace, which list_proposals prints in full, and send the '
      + 'whole passage. A revision that would delete text of the paper your suggestion so far keeps is refused, '
      + 'naming that text, unless you pass deletes: true. The answer shows the resulting change. The reader sees it marked as revised. Refused, with the reason, if it was '
      + 'already accepted, rejected or withdrawn, or the token is not its own. This cannot accept anything. '
      + 'Simpler and safer for anything but a reworded reason: propose_edit with text, the whole file as you now suggest it.',
    schema: {
      type: 'object',
      properties: {
        project: PROJECT_ARG,
        epic: { type: 'string', description: 'Optional; the suggestion is found by id within the project.' },
        id: { type: 'string', description: 'The id propose_edit returned.' },
        token: { type: 'string', description: 'The revision token propose_edit returned for that id.' },
        replace: {
          type: 'string',
          description: 'The new text for the whole of the stored find, everything that stays included. Empty deletes it all, and needs deletes: true.',
        },
        deletes: DELETES_ARG,
        why: { type: 'string', description: 'The new one-sentence reason.' },
      },
      required: ['project', 'id', 'token'],
    },
    run(args) {
      const named = projectArg(args.project)
      if ('error' in named) return named.error
      const id = str(args.id, 80)
      const token = typeof args.token === 'string' ? args.token.slice(0, 200) : ''
      const hasReplace = typeof args.replace === 'string'
      const why = str(args.why, MAX_WHY)
      if (!hasReplace && !why) return 'Nothing to revise: give a new replace, a new why, or both.'
      const found = findInProject(named.project, id)
      if (!found) {
        const r = reviseOne(named.project, str(args.epic, MAX_SLUG), id, token, () => ({ refuse: '' }))
        return r.ok ? '' : r.why
      }
      const { epic } = found
      /* Measure against the disk first, so a revision is made against the file as it is. */
      settled(named.project, epic)
      let lost = null as Lost | null
      const made = reviseOne(named.project, epic, id, token, (current) => {
        if (!hasReplace) return { ...current, why: why || current.why }
        if (!current.asked) return { refuse: 'This suggestion carries no quoted text, so its words cannot be revised. File a new one.' }
        const replace = args.replace as string
        if (replace.length > MAX_TEXT) {
          return { refuse: `That text is longer than ${MAX_TEXT.toLocaleString('en')} characters. Edit the .tex directly instead; Paper shows it for review.` }
        }
        if (replace.includes('\0')) return { refuse: 'That text holds a NUL byte, which a .tex file does not.' }
        const source = readSource(epic, current.file, named.project)
        const was = hashesOf(epic, named.project)?.[current.file]
        if (source === null || !was) return { refuse: `${current.file} can no longer be read, so the suggestion cannot be measured.` }
        const worked = propose(source, current.asked.find, replace)
        if ('why' in worked) return { refuse: worked.why }
        /* In the file once, and held back all the same: it stands in other words than were quoted. */
        if (current.held) {
          return { refuse: `The text it quotes is now part of other words in ${current.file}, so it cannot be put there. Withdraw it with withdraw_edit and file a new one, with find as the file reads now.` }
        }
        const at = source.indexOf(current.asked.find)
        const outside = source.slice(0, at) + source.slice(at + current.asked.find.length)
        /* Any of it, however much comes in its place: the caller does not send find here, so this is the one
           place it can have forgotten what else was in it. */
        lost = lostBetween(current.asked.find, current.asked.replace, replace, outside)
        if (lost && !meansDeletes(args.deletes)) {
          return { refuse: notRevised(lost, current.asked, changeSaid(current.file, source, current.asked.find, replace)) }
        }
        const mates = groupOf(named.project, epic, current).filter((p) => p.id !== current.id)
        if (mates.some((p) => p.from < worked.to && worked.from < p.to)) {
          return { refuse: 'That would cover the same words as another suggestion in its group, so the group could not apply as a whole.' }
        }
        const run = mates.length
          ? runsTogether([...mates.map((p) => ({ ...p, passage: passageOf(p) })), { ...worked, passage: passageOf({ ...worked, asked: { find: current.asked.find, replace } }) }])
          : null
        if (run) return { refuse: runTogetherSaid(current.group!, run) }
        return {
          ...current,
          from: worked.from,
          to: worked.to,
          text: worked.text,
          was_text: worked.was_text,
          was,
          why: why || current.why,
          asked: { find: current.asked.find, replace },
          held: undefined,
        }
      })
      if (!made.ok) return made.why
      const asked = made.proposal.asked
      const source = asked ? readSource(epic, made.proposal.file, named.project) : null
      if (source !== null) measured(made.proposal, source)
      return [
        `Revised ${made.proposal.id} (revision ${made.proposal.revisions}). It stays pending under the same id and `
          + 'the reader sees it marked as revised. Nothing is written until the person accepts it.',
        ...(lost ? [`It also deletes text your earlier version left in place${lostSaid(lost)}.`] : []),
        ...(asked && source !== null ? [changeSaid(made.proposal.file, source, asked.find, asked.replace)] : []),
        ...filedCheck(named.project, epic, made.proposal.id),
      ].join('\n')
    },
  },

  /**
   * Take back a suggestion YOU filed, while it waits. It leaves the reader's
   * view and is kept only as a "withdrawn" line in list_proposals.
   */
  withdraw_edit: {
    description:
      'Withdraw a suggestion you filed with propose_edit, while it is still pending. Needs its revision token. It '
      + 'disappears from the reader and is listed by list_proposals as withdrawn. If it belongs to a group, the '
      + 'whole group is withdrawn. Refused, with the reason, if it was already answered or the token is not its '
      + 'own. This cannot accept anything.',
    schema: {
      type: 'object',
      properties: {
        project: PROJECT_ARG,
        epic: { type: 'string', description: 'Optional; the suggestion is found by id within the project.' },
        id: { type: 'string', description: 'The id propose_edit returned.' },
        token: { type: 'string', description: 'The revision token propose_edit returned for that id.' },
      },
      required: ['project', 'id', 'token'],
    },
    run(args) {
      const named = projectArg(args.project)
      if ('error' in named) return named.error
      const id = str(args.id, 80)
      const token = typeof args.token === 'string' ? args.token.slice(0, 200) : ''
      const done = withdraw(named.project, id, token)
      if (!done.ok) return done.why
      return done.ids.length === 1
        ? `Withdrew ${done.ids[0]}. It is no longer shown to the reader.`
        : `Withdrew ${done.ids.length} suggestions that were filed together as a group (${done.ids.join(', ')}). They are no longer shown to the reader.`
    },
  },

  /**
   * What is still waiting, so an agent can tell "not answered yet" from "gone".
   *
   * Without it a proposal is posted into silence: an agent that made three
   * suggestions has no way to learn that two were accepted and one was dropped
   * because it covered the same words as another. That is not a nicety — an
   * agent which cannot see the outcome will re-propose, and re-proposing an
   * accepted change is how a paragraph gets edited twice.
   *
   * It says why each one is there and not what it did to the file, because it
   * has not done anything to the file.
   */
  list_proposals: {
    description:
      'Every change on one paper that the person has not answered yet: suggestions filed with propose_edit '
      + '(kind staged: the file is untouched until they accept) and changes found in the files themselves '
      + '(kind disk: somebody edited the .tex directly; kind new or deleted for a whole file). Each line has the '
      + 'id, the file, the change as old -> new, the reason, and kind, order and state in brackets. old -> new is '
      + 'only the words that differ. Under a suggestion are the stored find and replace in full, as JSON strings: '
      + 'revise_edit replaces all of that find, so start from that replace. A state of "out of date" says the quoted text changed since it was suggested. A change that is not here was '
      + 'accepted, declined, withdrawn or taken in by Auto accept; compiles: … is whether the paper compiles with a '
      + 'suggestion in it, when that is known (its group whole; the first error as a JSON string, where LaTeX words it itself). The latest answered ones follow, and a declined '
      + 'one carries the person\'s reason when they gave one (reason: "…"), which you should read before proposing '
      + 'that change again. Suggestions are kept on this machine and survive a restart of this server.',
    schema: {
      type: 'object',
      properties: { project: PROJECT_ARG, epic: { type: 'string' } },
      required: ['project'],
    },
    run(args) {
      const epic = str(args.epic, MAX_SLUG)
      if (!isEpic(epic)) return 'that is not an epic name'
      const named = projectArg(args.project)
      if ('error' in named) return named.error
      const all = everything(named.project, epic)
      const gone = all.said
      const held = all.proposals
      const recent = outcomesFor(named.project, epic).slice(0, 10).map(outcomeLine)
      const auto = (all.review?.accepted ?? [])
        .filter((a) => a.by === 'auto')
        .slice(0, 5)
        .map((a) => `accepted-${a.n}\t${a.file}\tstate: accepted automatically`)
      const unread = notShown(named.project, epic)
      if (!held.length) return [...(unread ? [unread] : []), ...(gone ? [gone] : unread ? [] : ['Nothing is waiting on that paper.']), ...recent, ...auto].join('\n')
      /* The reading order a person walks them in: the paper's files as the
         paper names them, then position in the file; a group is one stop. */
      const reading = readPaper(epic, named.project)
      const files = reading ? filesOf(reading) : []
      const walked = [...held].sort((x, y) => files.indexOf(x.file) - files.indexOf(y.file) || x.from - y.from)
      const orderOf = new Map<string, number>()
      const seen = new Map<string, number>()
      for (const p of walked) {
        const stop = p.group ? `g:${p.group}` : `p:${p.id}`
        if (!seen.has(stop)) seen.set(stop, seen.size + 1)
        orderOf.set(p.id, seen.get(stop)!)
      }
      const lines = held.map((p) => {
        const kind = p.kind ?? 'staged'
        const change = kind === 'disk' ? `${p.text} -> ${p.was_text}` : kind === 'staged' ? `${p.was_text} -> ${p.text}` : kind === 'new' ? '(new file)' : '(deleted file)'
        const state = p.held ? `out of date (${p.held})` : 'pending'
        const extras = [
          `kind: ${kind}`,
          `state: ${state}`,
          `order: ${orderOf.get(p.id)} of ${seen.size}`,
          p.revisions ? `revised ${p.revisions}x` : '',
          p.group ? `group: ${p.group}` : '',
          kind !== 'staged' && !p.why ? 'no reason yet: explain_change attaches one' : '',
          compilesSaid(p.check),
        ].filter(Boolean)
        const line = `${p.id}\t${p.file}\t${change}\t${p.why}\t(${extras.join(', ')})`
        /* The whole pair as stored, never the narrowed middle: a revision replaces all of it (#90). */
        if (kind !== 'staged' || !p.asked) return line
        return [line, `  find: ${JSON.stringify(p.asked.find)}`, `  replace: ${JSON.stringify(p.asked.replace)}`].join('\n')
      })
      return [...(unread ? [unread] : []), ...(gone ? [gone] : []), ...lines, ...recent, ...auto].join('\n')
    },
  },

  /**
   * Say why a change that is already in the file is there.
   *
   * An agent that edited the .tex directly has made a change nobody asked it
   * to explain; Paper shows it for review all the same, and this is how its
   * reason gets beside it. It touches a note in this module's own store and
   * never the paper, accepts nothing and cannot turn Auto accept on.
   */
  explain_change: {
    description:
      'Attach or replace the reason of a change that is waiting for review in the files themselves (kind disk, '
      + 'new or deleted in list_proposals) — for example one you made by editing the .tex directly. The person '
      + 'sees it beside the change and may edit it. This writes a note, never the paper, and cannot accept, '
      + 'cancel or change any setting.',
    schema: {
      type: 'object',
      properties: {
        project: PROJECT_ARG,
        epic: { type: 'string' },
        id: { type: 'string', description: 'The id list_proposals shows for the change.' },
        why: { type: 'string', description: 'One sentence saying why.' },
      },
      required: ['project', 'id', 'why'],
    },
    run(args) {
      const epic = str(args.epic, MAX_SLUG)
      if (!isEpic(epic)) return 'that is not an epic name'
      const named = projectArg(args.project)
      if ('error' in named) return named.error
      const id = str(args.id, 80)
      const why = str(args.why, MAX_WHY)
      if (!why) return 'Say why, in a sentence.'
      const ctx = ctxOf(named.project, epic)
      if (!ctx) return noPaper(epic, named.project)
      if (!explain(ctx, id, why)) {
        return 'There is no change waiting on that paper with that id. list_proposals shows what is there; a suggestion filed with propose_edit takes its reason from revise_edit.'
      }
      return `Recorded the reason of ${id}. The person sees it beside the change.`
    },
  },
}

/**
 * What filing `next` in the place of the filer's own pending suggestions would
 * take from the paper that they leave in it.
 *
 * Several are measured together, over the stretch they and the new one quote:
 * each changes its own words, and what counts as kept is what is left once all
 * of them are in. One whose quote is no longer in the file exactly once says
 * nothing about the file as it is, and is left out.
 */
function lostByFolding(
  source: string,
  hash: string,
  own: readonly Proposal[],
  next: { find: string; replace: string; first: number },
): Lost | null {
  const changes = own.flatMap((p) => {
    const now = refile(p, source, hash)
    return now && p.asked ? [{ at: source.indexOf(p.asked.find), find: p.asked.find, from: now.from, to: now.to, text: now.text }] : []
  })
  if (!changes.length) return null
  const start = Math.min(next.first, ...changes.map((c) => c.at))
  const end = Math.max(next.first + next.find.length, ...changes.map((c) => c.at + c.find.length))
  const passage = source.slice(start, end)
  const base = bytesOf(source.slice(0, start))
  let earlier = Buffer.from(passage)
  /* From the end backwards, so a splice moves nothing still to come. */
  for (const c of [...changes].sort((x, y) => y.from - x.from)) {
    earlier = Buffer.concat([earlier.subarray(0, c.from - base), Buffer.from(c.text), earlier.subarray(c.to - base)])
  }
  const later = source.slice(start, next.first) + next.replace + source.slice(next.first + next.find.length, end)
  return lostBetween(passage, earlier.toString(), later, source.slice(0, start) + source.slice(end))
}

/** Why two suggestions cannot be in one group: what they would write where they touch. */
function runTogetherSaid(group: string, word: string): string {
  return `That change and another in group "${group}" change words that touch, and one quotes words the other changes: accepted together they would write ${JSON.stringify(word)}. Make them one suggestion.`
}

/** Which one, and what is the matter with it: the start of what it quoted, and how that stands in the file. */
function outOfDateSaid(p: Proposal): string {
  const words = (p.asked?.find ?? p.was_text).replace(/\s+/g, ' ').trim()
  const how =
    p.held === 'changed' ? (p.was_text === p.asked?.find ? 'a word it begins or ends with was changed' : 'part of it was rewritten') : p.held === 'ambiguous' ? 'it is in the file more than once' : 'it is not in the file any more'
  return `\u201c${words.length > 60 ? `${words.slice(0, 59)}\u2026` : words}\u201d in ${p.file} (${how})`
}

/**
 * The pending list, measured against the disk before it is read.
 *
 * ## Why every reader of the list goes through this
 *
 * `carryAll` keeps the list right across writes this process makes. This is
 * the other half: a file rewritten by somebody else — an editor, a merge —
 * leaves every proposal on it carrying a hash the door will refuse, and the
 * only honest thing to hand a page or an agent is a list measured against the
 * file as it now is. `remeasure` does the deciding; this is the wiring that
 * gives it a file's hash and source, read fresh, and only for a file it asks
 * about — a list whose hashes all still match costs no read at all.
 *
 * A read that changes what this process holds is a thing worth pausing on,
 * and it is admitted because what changed is not a record but a MEASUREMENT.
 * Nothing on the disk moves; a suggestion that was already un-acceptable
 * becomes acceptable again where the quoted text still is, and is held as out of date
 * where it is not. Deferring that to a write door would leave the list wrong
 * for exactly as long as nobody pressed anything, which is the whole time a
 * person spends reading. What it answers is the ones held, for the caller
 * to say out loud.
 */
function settled(project: string, epic: string): { file: string; why: string }[] {
  return remeasure(project, epic, (file) => {
    const hash = hashesOf(epic, project)?.[file]
    const source = readSource(epic, file, project)
    return hash && source !== null ? { hash, source } : null
  })
}

/**
 * Everything reviewable on one paper, staged suggestions and changes found on
 * disk together, and the facts the page draws beside them.
 *
 * Staged suggestions are measured against the disk first (`settled`), then the
 * files are compared with their baseline (`reviewOf`). What the page gets is
 * ONE list: the same tag, keys and walk serve both kinds.
 */
function listOf(project: string, epic: string): Proposal[] {
  return everything(project, epic).proposals
}

function everything(project: string, epic: string): { proposals: Proposal[]; ctx: Ctx | null; review: Review | null; said: string } {
  const said = lostBecause(settled(project, epic))
  const staged = pendingFor(project, epic)
  const ctx = ctxOf(project, epic)
  const review = ctx ? reviewOf(ctx) : null
  return { proposals: withChecks(project, epic, versionsOf([...staged, ...(review?.changes ?? [])])), ctx, review, said }
}

/**
 * Each suggestion with what is known of whether the paper compiles with it.
 *
 * Reading the list is what asks (`compile/check.ts`): what is not known is
 * compiled in the background, in a scratch copy, and the next read says it.
 * Nothing waits for it here.
 */
function withChecks(project: string, epic: string, all: Proposal[]): Proposal[] {
  const checked = checksFor(project, epic, all, sameWords, (at) => toKnow(project, epic, at))
  together.set(`${project}\0${epic}`, checked?.together ?? null)
  return checked ? all.map((p) => (checked.by.has(p.id) ? { ...p, check: checked.by.get(p.id)! } : p)) : all
}

/** What was last said of all the suggestions of a paper accepted together: beside the list, in `reviewFacts`. */
const together = new Map<string, Check | null>()
onProjectLeft((project) => {
  for (const key of [...together.keys()]) if (key.startsWith(`${project}\0`)) together.delete(key)
})

/** What an agent is told of it, when it is known. The words are the engine's in part, so they are data: a JSON string. */
function compilesSaid(check: Check | undefined): string {
  if (!check) return ''
  if (check.state === 'ok' || check.state === 'fixes') return 'compiles: yes'
  const first = JSON.stringify(errorForAgent(check.first ?? ''))
  if (check.state === 'breaks') return `compiles: no, and without it the paper does: ${first}`
  if (check.state === 'already') return `compiles: no, and it is not known to be why: ${first}`
  if (check.state === 'none') return `compiles: ${JSON.stringify(check.says)}`
  return 'compiles: not known yet'
}

/** The same, as a line of the answer to the call that filed or revised it. Never waited for. */
function filedCheck(project: string, epic: string, id: string): string[] {
  if (!checksAreOn()) return []
  const check = listOf(project, epic).find((p) => p.id === id)?.check
  if (!check) return []
  if (check.state === 'checking' || check.state === 'later') return ['Whether the paper compiles with it is being found out; list_proposals says when it is known.']
  return [`The paper with it ${compilesSaid(check)}`]
}

/**
 * Mark the changes that are about the same words, so the page draws ONE item.
 *
 * Two filers' suggestions over the same words, and a suggestion beside a change
 * somebody already made in the file there, are versions of one passage. They
 * share an `alt`; the person sees one tag with both versions in it, picks one
 * (the others go with it) or cancels them all. Overlap is of the ranges drawn
 * (the words each is about), touching or sharing a byte, or of one quoted text.
 */
/** Two changes are about the same words: their ranges touch or share a byte, or they quote one text. */
function sameWords(a: Proposal, b: Proposal): boolean {
  if (a.file !== b.file) return false
  if (a.asked && b.asked && a.asked.find === b.asked.find) return true
  const az = a.from === a.to
  const bz = b.from === b.to
  if (az && bz) return a.from === b.from
  if (az) return b.from < a.from && a.from < b.to
  if (bz) return a.from < b.from && b.from < a.to
  return a.from < b.to && b.from < a.to
}

function versionsOf(all: Proposal[]): Proposal[] {
  const live = all.filter((p) => (p.kind === undefined || p.kind === 'staged' || p.kind === 'disk') && p.held !== 'gone')
  const parent = new Map<string, string>()
  const find = (id: string): string => {
    let at = id
    while ((parent.get(at) ?? at) !== at) at = parent.get(at)!
    return at
  }
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i]!
      const b = live[j]!
      if (a.group && a.group === b.group) continue
      if (sameWords(a, b)) parent.set(find(b.id), find(a.id))
    }
  }
  const members = new Map<string, Proposal[]>()
  for (const p of live) members.set(find(p.id), [...(members.get(find(p.id)) ?? []), p])
  const alt = new Map<string, string>()
  for (const group of members.values()) {
    if (group.length < 2) continue
    const lead = [...group].sort((x, y) => x.from - y.from || x.at - y.at)[0]!
    for (const p of group) alt.set(p.id, `alt-${lead.id}`)
  }
  return all.map((p) => (alt.has(p.id) ? { ...p, alt: alt.get(p.id)! } : p))
}

/**
 * What `/api/proposals` answers: what has been suggested about this paper and not yet answered,
 * and the facts beside it. No project is an empty list (see the door).
 */
export function proposalsAnswer(project: string | null, epic: string): Record<string, unknown> {
  if (project === null) return { ok: true, proposals: [], auto: false, jump: true, baseline: null, accepted: [], untracked: [] }
  /* Measured against the disk first — see `settled` — and what that holds
     back rides along as a sentence, because a suggestion going out of date
     while somebody was deciding about it reads as the page losing it. Then
     the files are compared with their baseline: see `review.ts`. */
  const all = everything(project, epic)
  return { ok: true, proposals: all.proposals, ...reviewFacts(all.review, project, epic), said: all.said }
}

/** What `/api/uncommitted` answers: git's standing and the disk's hashes. No project, or no paper, is `nogit`. */
export function uncommittedAnswer(project: string | null, epic: string): Record<string, unknown> {
  if (project === null) return { ok: true, standing: { at: 'nogit' }, hashes: null }
  const dir = paperRoot(epic, project)
  if (!dir) return { ok: true, standing: { at: 'nogit' }, hashes: null }
  /*
   * Two answers to one question — "what has changed under this paper since
   * I last looked?" — from the two things that can answer it.
   *
   * `standing` is git's: what would go into a commit. `hashes` is the
   * disk's: what each file of the paper IS right now, keyed exactly as
   * `Paper.hashes` is, so a page can lay the two side by side and learn
   * that a chapter it is showing has been rewritten under it — by an
   * editor, by a merge, by a checkout — without re-reading the paper on
   * every tick to find out. It is how the page hears about a change this
   * process did not make — since 2.8.0 told that something moved by
   * `watch.ts`, which watches the folder, and then reading this — and the
   * paper door is deliberately not what it reads, because a paper is tens of
   * kilobytes parsed and a hash is a line. See `hashesOf`.
   *
   * The two ride together rather than on two doors because they are read on
   * the same tick for the same reason, and because they are the same
   * question asked of two witnesses; a `standing` of `clean` beside hashes
   * that differ from the page's is the reader's editor having committed for
   * them, which is a thing worth being able to see in one answer.
   *
   * The union as `git.ts` composed it, not flattened into a row of always-
   * present fields. The page draws a different control for each branch, and
   * a `files: []` sitting beside `at: 'refused'` is an empty list that means
   * nothing pretending to be one that means "none".
   */
  const ctx = ctxOf(project, epic)
  const gitBacked = ctx !== null && isGitBacked(ctx)
  return {
    ok: true,
    standing: gitBacked ? standingStaged(dir, scopeOf(epic, project) ?? ['.']) : standing(dir, scopeOf(epic, project)),
    /* What "changed since the last commit" is measured by: what was accepted
       (staged) where the paper is tracked in git, the working files otherwise. */
    measuredBy: gitBacked ? 'staged' : 'files',
    hashes: hashesOf(epic, project),
  }
}

/**
 * Both answers in one, and its tag (2.8.0): `/api/changes`, and what `watch.ts` measures to decide
 * whether a page watching the paper is told. The tag is the first 16 hex of a sha-256 of the answer.
 */
export function changesOf(project: string | null, epic: string): { body: Record<string, unknown>; tag: string } {
  const body = { ...proposalsAnswer(project, epic), ...uncommittedAnswer(project, epic), ok: true }
  return { body, tag: createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16) }
}

/** What goes beside the list in every answer: the setting, the baseline in words, what was accepted lately. */
function reviewFacts(review: Review | null, project: string, epic: string): Record<string, unknown> {
  return {
    /* Declined, set aside or withdrawn, and which (#72): the history the Changes pane shows under Declined
       (2.26.1); a declined one can still be given a reason. Text only. */
    declined: declinedKept(project, epic).map((o) => ({
      id: o.id,
      file: o.file,
      /* The passage as quoted and as proposed: one readable pair, not a narrowed middle beside a whole. */
      old: (o.find ?? o.was_text).slice(0, 400),
      new: o.replace.slice(0, 400),
      why: o.why,
      at: o.declinedAt ?? o.at,
      reason: o.declinedReason ?? '',
      how: o.state === 'rejected' ? 'declined' : o.state === 'withdrawn' ? 'withdrawn' : 'superseded',
      ...(typeof o.from === 'number' ? { from: o.from } : {}),
      count: o.group ? outcomesFor(project, epic).filter((x) => x.group === o.group && x.state === o.state).length : 1,
    })),
    auto: review?.auto ?? false,
    jump: review?.jump ?? true,
    readOnly: review?.readOnly ?? null,
    /* What is kept and cannot be shown: never an empty list that looks like "none waiting" (#90). */
    unread: notShown(project, epic),
    baseline: review ? { mode: review.mode, says: review.baseline } : null,
    accepted: (review?.accepted ?? []).map((a) => ({ n: a.n, file: a.file, old: a.old.slice(0, 200), new: a.new.slice(0, 200), why: a.why, at: a.at, by: a.by, kind: a.kind })),
    untracked: review?.untracked ?? [],
    /* Whether the paper compiles with all of them accepted, and the last accept when it stopped the paper compiling (#90). */
    together: together.get(`${project}\0${epic}`) ?? null,
    broke: brokeOf(project, epic, () => textKey(project, epic)),
  }
}

/** The commit message for what the author accepted: reasons, and where they changed the words. */
function acceptedBody(project: string, epic: string): string {
  const list = acceptedSinceCommit(project, epic)
  if (!list.length) return ''
  const lines: string[] = []
  let used = 0
  for (const one of list) {
    const reason = one.why ? one.why.replace(/\s+/g, ' ').slice(0, 200) : 'no reason given'
    const line = `- ${one.file}: ${reason}${one.adjusted ? ' (adjusted by the author)' : ''}${one.by === 'auto' ? ' (accepted automatically)' : ''}${one.filer ? ` [proposed by ${one.filer.replace(/\s+/g, ' ').slice(0, 60)}]` : ''}`
    used += line.length + 1
    if (used > 1800) {
      lines.push(`- … and ${list.length - lines.length} more`)
      break
    }
    lines.push(line)
  }
  return `Accepted changes since the last commit:\n${lines.join('\n')}`
}

/** Rendered text of a run of segments, as one line — the same spelling the outline uses. */
const text = plainText

interface Rpc {
  id?: number | string
  method?: string
  params?: { name?: string; arguments?: Record<string, unknown> }
}

function mcp(rpc: Rpc): Reply {
  const reply = (result: unknown) => ok({ jsonrpc: '2.0', id: rpc.id ?? null, result })

  if (rpc.method === 'initialize') {
    return reply({
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: ID, version: VERSION },
      instructions:
        'The papers the epics in this workspace are aimed at: LaTeX on disk, edited as source beside its compiled ' +
        'PDF. Four tools read, one lists what is waiting, one suggests, two revise or withdraw your own pending ' +
        'suggestion and one explains a change. Review is triggered by the state of the files: any change in a ' +
        '.tex file, whoever made it, is shown to the person for acceptance. Prefer propose_edit when you can ' +
        'explain the change — the file stays untouched until the author accepts, and it takes markup as well as ' +
        'prose. If you edit the .tex directly, Paper shows every changed passage for review unless the author ' +
        'turned on Auto accept; add a reason with explain_change. propose_edit returns a revision token: to ' +
        'change or take back a suggestion while it is pending, call revise_edit or withdraw_edit with that token ' +
        'rather than filing a replacement — they touch only your own pending suggestion and cannot accept it. A ' +
        'replace always takes the place of the whole find; list_proposals prints both in full, every answer shows ' +
        'the resulting change, and a revision that would delete text the earlier one kept is refused unless it says deletes: true. ' +
        'Suggestions survive a restart; one whose quoted text changed shows as out of date. A move is an ' +
        'insertion and a deletion filed with the same group. list_proposals lists everything waiting, staged or ' +
        'on disk; a suggestion the person declined may carry their reason there. No tool here accepts or cancels a change or toggles Auto accept: those are the person\'s. It ' +
        'reads no tracker and holds no credential, so nothing here can tell you whether the work a paper cites ' +
        'has landed.',
    })
  }
  /* A notification carries no id and is answered with nothing. */
  if (typeof rpc.method === 'string' && rpc.method.startsWith('notifications/')) {
    return { status: 202, body: null }
  }

  if (rpc.method === 'tools/list') {
    return reply({
      tools: Object.keys(TOOLS).map((name) => ({
        name,
        description: TOOLS[name]!.description,
        inputSchema: TOOLS[name]!.schema,
        annotations: annotationsOf(name),
      })),
    })
  }

  if (rpc.method === 'tools/call') {
    const name = String(rpc.params?.name ?? '')
    /* `hasOwn`, because `name` is a string the caller chose and a bare lookup
       finds `constructor` on the prototype of any plain object — after which
       `.run(args)` is a TypeError thrown out of a request handler rather than
       an answer saying there is no such tool. */
    if (!Object.hasOwn(TOOLS, name)) {
      const shown = name.length > 60 ? `${name.slice(0, 60)}…` : name
      return reply({ content: [{ type: 'text', text: `no tool "${shown}" here` }], isError: true })
    }
    const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>
    try {
      return reply({ content: [{ type: 'text', text: TOOLS[name]!.run(args) }] })
    } catch (e) {
      return reply({
        content: [{ type: 'text', text: `that could not be read: ${(e as Error).message}` }],
        isError: true,
      })
    }
  }

  return {
    status: 404,
    body: { jsonrpc: '2.0', id: rpc.id ?? null, error: { code: -32601, message: String(rpc.method) } },
  }
}

/**
 * One answered suggestion as `list_proposals` says it. A declined one carries
 * the person's reason, quoted as data (`JSON.stringify`), and who and when.
 */
function outcomeLine(o: Outcome): string {
  const how =
    o.state === 'accepted' && o.undoneAt
      ? 'accepted, then taken back by the author: the paper did not compile after it'
      : o.state === 'accepted' && o.editedByAuthor
      ? 'accepted, adjusted by the author'
      : o.state === 'dropped' && o.supersededBy
        ? `superseded: the author accepted ${o.supersededBy}, a change to the same words; not declined`
        : o.state === 'dropped'
        ? 'dropped, the text it was about changed'
        : o.state === 'rejected'
          ? 'declined by the author'
          : o.state
  if (o.state !== 'rejected') return `${o.id}\t${o.file}\tstate: ${how}`
  const when = new Date(o.declinedAt ?? o.at).toISOString()
  const reason = o.declinedReason ? `reason: ${JSON.stringify(o.declinedReason)}` : 'no reason given'
  return `${o.id}\t${o.file}\t${o.was_text.replace(/\s+/g, ' ').slice(0, 80)} -> ${o.replace.replace(/\s+/g, ' ').slice(0, 80)}\tstate: ${how} at ${when}\t${reason}`
}

/**
 * Every door but the page, as one function.
 *
 * `null` means "this path is not ours", and the caller passes it on to Vite —
 * which is how the page, the client module and Vite's own hot-reload socket
 * keep working without being enumerated here.
 */
/** The place token of the MCP call being answered, or null. See `answerAt`'s `/mcp`. */
let askingPlace: string | null = null

export function answerAt(
  method: string,
  path: string,
  query: URLSearchParams,
  body: Record<string, unknown> | null,
  ticket: string | null = null,
): Reply | null {
  if (path === '/healthz') return ok({ ok: true, id: ID, version: VERSION })

  if (path === '/mcp') {
    if (method !== 'POST') return bad('the MCP door takes POST', 405)
    if (!body || typeof body.method !== 'string') {
      return { status: 400, body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'not a request' } } }
    }
    /* The calling session's place token, when its door URL carries one: kept
       beside a suggestion it files, so the session can be told once what the
       person decided, when it has answered them all (`tell.ts`). Only while this one call is answered. */
    const place = query.get(PLACE_PARAM)
    askingPlace = place && PLACE_TOKEN.test(place) ? place : null
    try {
      return mcp(body as Rpc)
    } finally {
      askingPlace = null
    }
  }

  if (path === '/api/papers' && method === 'GET') {
    const project = projectOf(str(query.get('project'), MAX_PROJECT))
    /*
     * Three fields rather than one list, because an empty list is three
     * different sentences and the page draws a different screen for each.
     *
     *  - `project: null` — nobody has said which project. Not a fault: it is
     *    where a page starts before a host greets it, and where an unframed
     *    page stays until somebody puts `?project=` in the URL.
     *  - `project` set, `keeps: false` — the project is open and has never held
     *    a paper: there is no `.kehikot/paper/` in it. The answer is where
     *    papers go, not which file is missing. It asks about that folder and
     *    not about `.kehikot/`, which exists wherever any module has saved
     *    anything and would answer yes for a project with no papers at all.
     *  - `project` set, `keeps: true`, `papers: []` — an ordinary project that
     *    has no papers yet, which is a true and unremarkable thing to say.
     *
     * Collapsing any two of these is the failure the host's own holdings code
     * is written to avoid: an app that says "no papers" and quietly means "I
     * was not told where to look" has told somebody the opposite of the truth.
     *
     * `project` is echoed back RESOLVED rather than as it arrived, because the
     * page prints it, and a page printing the string it sent proves only that
     * it can remember its own arguments. What is useful on screen is the
     * directory this server actually looked in.
     */
    return ok({
      ok: true,
      project,
      keeps: keepsPapers(project),
      papers: listPapers(project),
    })
  }

  if (path === '/api/paper' && method === 'GET') {
    const epic = str(query.get('epic'), MAX_SLUG)
    /* Refused the same way whether or not the paper exists. A refusal that
       distinguished "no such paper" from "not an epic name" would be a way to
       enumerate what is on this disk. */
    if (!isEpic(epic)) return bad('that is not an epic name')
    const project = projectOf(str(query.get('project'), MAX_PROJECT))
    /* 409 rather than 404: there is no answer to "is there a paper for this
       epic" until there is a project to have one in. A 404 would be a claim
       about a directory this app has not been shown. Another module says the same
       thing at the same door, in the same words, for the same reason. */
    if (project === null) return { status: 409, body: { ok: false, error: NOWHERE, project: null } }
    const paper = readPaper(epic, project)
    /* An epic with no paper is an ANSWER, not a failure: most epics have none,
       the page asks about every epic the canvas opens, and what it draws for
       this is its ordinary empty state. A 404 here put a red line in the
       console of every canvas that opened such an epic, for nothing that had
       gone wrong. So it is `ok: false` under 200 — still not a paper, still
       its sentence — and the statuses are kept for what IS wrong: no project
       (409), a name that is not an epic's (400).

       `where` rides along, because the next thing anybody wants to know is
       where it would have been — and the page draws a button that needs it.
       It is on the answer rather than fetched separately so the two cannot
       disagree about which epic they are talking about. */
    if (!paper) return ok({ ok: false, error: noPaper(epic, project), where: whereItWouldGo(epic, project) })
    return ok({ ok: true, paper })
  }

  /*
   * Start a paper for an epic: the one door here that writes.
   *
   * A POST because it makes something, and the only body it takes is the epic
   * and the project — there is no content to send. What gets written is in
   * `startPaper`, along with why it refuses rather than overwrites and why this
   * module having exactly one writer is worth saying out loud.
   *
   * The refusal is a 409 and not a 400: "there is already something there" is
   * not a malformed request, it is a request that arrived second, and a page
   * that had drawn the button before somebody else made the folder is the
   * ordinary way to get here.
   */
  if (path === '/api/paper' && method === 'POST') {
    /* The ticket, on this door as well as on the edit door. It predates the
       ticket and did without one, which was survivable only because the worst
       it can do is nothing — it refuses rather than overwrites. Both writers
       demanding the same thing is one rule to read instead of two, and a reader
       who found one write gated and the other not would reasonably conclude the
       gate was decorative. */
    const refused = unticketed(ticket)
    if (refused) return refused
    const epic = str(query.get('epic'), MAX_SLUG)
    if (!isEpic(epic)) return bad('that is not an epic name')
    const project = projectOf(str(query.get('project'), MAX_PROJECT))
    if (project === null) return { status: 409, body: { ok: false, error: NOWHERE, project: null } }
    /* At most one of the two, and a template wins if both are said: it is the
       narrower thing to have meant. Neither is the plain article it always was. */
    const template = str(body?.template, 40)
    const folder = str(body?.folder, MAX_PROJECT)
    const from: StartFrom | undefined = template ? { template } : folder ? { folder } : undefined
    /* On the tree, the space whose section is started: ids, root first; Root when none is said. */
    const space = Array.isArray(body?.space) ? (body.space as unknown[]).filter((one): one is string => typeof one === 'string').slice(0, 32) : []
    const started = startPaper(epic, project, from, space)
    if (!started.ok) return bad(started.why, 409)
    return ok({ ok: true, dir: started.dir, paper: readPaper(epic, project) })
  }

  /*
   * Save one file of the paper, whole. What the editor's Save does.
   *
   * ## This replaced `/api/edit`, and what that door was
   *
   * `/api/edit` took a byte range and a few characters, from a page that let a
   * reader type into rendered prose, and it refused anything with LaTeX markup
   * in it on either side. Both the view and the fence are gone: the page edits
   * the `.tex` itself, an editor holds a whole document, and so it sends one.
   *
   * What did not go is everything that made that door safe. The ticket, on the
   * body. The hash of the file as the page last read it, without which nothing
   * is written — see `writeFile`, and note that a whole-file write is the one
   * that would lose the MOST to a stale page, because it does not splice into
   * somebody else's change, it erases it. And the rename.
   *
   * ## 409, with what is on disk now
   *
   * A stale save answers 409 and carries the file as it now is, so the page can
   * put the choice in front of a person — take theirs, or keep mine — without a
   * second request racing a third writer.
   */
  if (path === '/api/file' && method === 'POST') {
    const refused = unticketed(ticket)
    if (refused) return refused
    const epic = str(query.get('epic'), MAX_SLUG)
    if (!isEpic(epic)) return bad('that is not an epic name')
    const project = projectOf(str(query.get('project'), MAX_PROJECT))
    if (project === null) return { status: 409, body: { ok: false, error: NOWHERE, project: null } }

    const file = str(body?.file, MAX_PATH)
    if (!file) return bad('which file')
    /* Not through `str`, which trims: the last newline of a file is part of
       the file, and a save that ate it would show as a change in every diff. */
    const text = typeof body?.text === 'string' ? body.text : null
    if (text === null) return bad('there is nothing to write there')
    const was = str(body?.was, 200)

    const before = readSource(epic, file, project)
    const written = writeFile(epic, { file, text, was }, project)
    if (written.ok && before !== null && text !== before) {
      /* The author's own act: the baseline moves by the author's edit
         operations only, so a change somebody else made in this file stays
         waiting for review. See `afterWrite`. */
      const ctx = ctxOf(project, epic)
      if (ctx) afterWrite(ctx, file, before, text)
    }
    if (!written.ok) {
      return {
        status: written.stale ? 409 : 400,
        body: {
          ok: false,
          error: written.why,
          stale: written.stale,
          ...(written.stale ? { source: readSource(epic, file, project), hash: hashesOf(epic, project)?.[file] ?? null } : {}),
        },
      }
    }
    /* Every pending suggestion was measured against the file as it was. They
       are looked for again by their own words — see `settled` — and the ones
       whose words this save rewrote are kept out of date, with a sentence saying so. */
    const said = lostBecause(settled(project, epic))
    /* A chapter that now pulls in another file has another document: what this
       module holds for the parts is published again, and the page is told when
       that changed anything, so it can tell the canvas. Nothing for an epic
       whose chapters this module does not keep. */
    const published = republish(project, epic)
    const after = everything(project, epic)
    return ok({ ok: true, hash: written.hash, paper: readPaper(epic, project), proposals: after.proposals, ...reviewFacts(after.review, project, epic), said, published })
  }

  /*
   * Which chapter is which part's, as this module keeps it: `chapters` is
   * `part id → file`, or null when it keeps nothing for this epic and the
   * chapters are still read off the parts the host sends. A read: no ticket,
   * and it writes nothing — see `chapters.ts`.
   */
  if (path === '/api/chapters' && method === 'GET') {
    const epic = str(query.get('epic'), MAX_SLUG)
    if (!isEpic(epic)) return bad('that is not an epic name')
    const project = projectOf(str(query.get('project'), MAX_PROJECT))
    if (project === null) return { status: 409, body: { ok: false, error: NOWHERE, project: null } }
    return ok({ ok: true, chapters: readChapters(project, epic) })
  }

  /*
   * Keep an epic's chapters: the whole mapping, as the page held it when a
   * person set one. Ticketed, like every write here. It writes this module's
   * own record and what it publishes from it, both under `.kehikot/paper/`,
   * and nothing in the paper. `published` says whether what the canvas is told
   * about the parts changed.
   */
  if (path === '/api/chapters' && method === 'POST') {
    const refused = unticketed(ticket)
    if (refused) return refused
    const epic = str(query.get('epic'), MAX_SLUG)
    if (!isEpic(epic)) return bad('that is not an epic name')
    const project = projectOf(str(query.get('project'), MAX_PROJECT))
    if (project === null) return { status: 409, body: { ok: false, error: NOWHERE, project: null } }
    const set = setChapters(project, epic, body?.chapters)
    return set.ok ? ok({ ok: true, chapters: set.chapters, published: set.published }) : bad(set.why, 404)
  }

  /*
   * What has been suggested about this paper and not yet answered.
   *
   * Ungated, like every other read here and for the same reason: a proposal is
   * about a paper anything on loopback can already read in full, so gating this
   * would cost an agent's `curl` a credential in exchange for hiding nothing.
   * What is NOT here is any way to change one — see the door below.
   */
  if (path === '/api/proposals' && method === 'GET') {
    const epic = str(query.get('epic'), MAX_SLUG)
    if (!isEpic(epic)) return bad('that is not an epic name')
    const project = projectOf(str(query.get('project'), MAX_PROJECT))
    /* 409 without a project, as `/api/paper` (#88): "nothing is waiting" was an answer about no
       project told to a page that then said so of the paper on screen. The page asks this after
       something changed the files, not on a clock, and a refused ask leaves what it held. */
    if (project === null) return { status: 409, body: { ok: false, error: NOWHERE, project: null } }
    return ok(proposalsAnswer(project, epic))
  }

  /*
   * Answer one suggestion: accept it, or reject it.
   *
   * ## This is the door that makes approval mean something
   *
   * `propose_edit` on `/mcp` files a suggestion and cannot apply it. This
   * applies one and cannot be reached from `/mcp` at all: it is HTTP, it is a
   * POST, and it demands this process's ticket, which is minted per run and
   * printed into the page. The MCP door emits no ticket, holds no ticket, and
   * has no tool that returns one — so the separation is not a flag somebody
   * could set, it is two doors with different keys.
   *
   * That is the honest extent of it, and the limit belongs in the code rather
   * than in a README nobody is reading at the moment it matters. The ticket
   * separates "this app's own page" from "something else on this machine that
   * guessed the port". It does not separate a person from an agent: an agent
   * with a shell here can fetch `/app`, read the ticket out of it and post to
   * this door — and could equally have skipped all of it and written to the
   * `.tex` with `sed`. What approval buys is not a fence around the disk. It is
   * that the ONE PATH THIS MODULE OFFERS AN AGENT does not write, so an agent
   * following the door it was given cannot change a paper behind the back of
   * the person reading it.
   *
   * ## Auto accept is the person's, and it is held where a person set it
   *
   * "Auto accept changes" (View menu) is remembered per project and epic on this
   * machine, and it is changed by `POST /api/review`, which demands the same
   * ticket as every write here. No MCP tool reaches it: a setting an agent could
   * flip would be an agent approving its own change. What it does is deliberately
   * small. A change found in the files is taken in by moving the baseline
   * forward (in git, staging it); nothing is written to the paper. An agent's
   * staged suggestion is accepted by the PAGE, pressing Accept as a finger
   * would, so the one path that writes the paper from a suggestion is still this
   * door and still carries the ticket.
   *
   * ## Accepting is the ordinary write path, not a second one
   *
   * `writeRange` — the same function `/api/edit` calls, with the same hash
   * check, the same `sourceRefuses` and the same atomic rename. A proposal
   * carries the hash of the file it was measured against, so one that has gone
   * stale is refused here exactly as a stale typed correction is, with the
   * paper as it now is sent back on the refusal.
   */
  if (path === '/api/proposal' && method === 'POST') {
    const refused = unticketed(ticket)
    if (refused) return refused
    const epic = str(query.get('epic'), MAX_SLUG)
    if (!isEpic(epic)) return bad('that is not an epic name')
    const project = projectOf(str(query.get('project'), MAX_PROJECT))
    if (project === null) return { status: 409, body: { ok: false, error: NOWHERE, project: null } }

    const decision = str(body?.decision, 20)
    const id = str(body?.id, 80)
    /* The person's reason for declining, optional: plain text, kept with the
       decision and said to the filer (`tell.ts`). Refused rather than clipped when long. */
    const reason = decision === 'reject' ? cleanReason(body?.reason) : ''
    if (reason === null) return bad(`A reason for declining is plain text of at most ${MAX_DECLINE_REASON} characters.`)
    /* The filer is told as soon as the seconds for Undo are over (`tell.ts`, via `settle`). What this
       one press declined is answered back, so that Undo takes back all of it. */
    const declinedHere: string[] = []
    const decline = (one: string) => {
      settle(project, epic, one, 'rejected', reason ? { declinedReason: reason } : {})
      declinedHere.push(one)
    }

    /* The other versions of this passage, if it has any: answering one answers
       the item. Read before anything changes the files. */
    const { mates, answered, related } = (() => {
      /* Not `everything`: that measures the suggestions against the disk, and an
         answer is measured against the page's hash, not smoothed over first. */
      const ctxNow = ctxOf(project, epic)
      const all = versionsOf([...pendingFor(project, epic), ...(ctxNow ? reviewOf(ctxNow).changes : [])])
      const me = all.find((p) => p.id === id)
      /* What this answer is about: the change, and the group it was filed in. */
      const answered = me ? all.filter((p) => p.id === id || (me.group !== undefined && p.group === me.group)) : []
      return { mates: me?.alt ? all.filter((p) => p.alt === me.alt && !answered.includes(p)) : [], answered, related: me ? relatedTo(all, id) : [] }
    })()
    const answerMates = (how: 'accept' | 'reject') => {
      for (const mate of mates) {
        if (mate.kind === 'disk') {
          /* A version already in the file is cancelled only when the whole item is. */
          if (how === 'reject') {
            const ctx = ctxOf(project, epic)
            if (ctx) cancelChange(ctx, mate.id)
          }
          continue
        }
        const one = proposalById(project, epic, mate.id)
        if (!one) continue
        /* A suggestion goes with the whole group it is in. */
        const members = groupOf(project, epic, one)
        if (how === 'reject') {
          for (const member of members) decline(member.id)
          continue
        }
        /*
         * Accepting one version sets aside only the versions about the SAME words as what was
         * accepted (#70). An item is every change linked to another by overlap, so one long rewrite
         * can tie ten small suggestions to each other and to one beside them; accepting that one
         * must not take the ten with it. What is set aside is not the person's decision: it is kept
         * as superseded by the accepted change, never as declined by the author. The rest stay
         * pending and are moved onto the file as it now is (`carryAll`).
         */
        const hit = answered.find((took) => members.some((member) => sameWords(member, took)))
        if (!hit) continue
        for (const member of members) settle(project, epic, member.id, 'dropped', { supersededBy: hit.id })
      }
    }

    /* Only words the person has seen (#90). The page says what it drew, and what reads otherwise now
       is not answered: not accepted, and not declined or put back either — cancelling a change in the
       files writes over them. Accepting one version of a passage needs that version (and its group)
       seen; the others are set aside, kept and listed, so one that has just arrived does not stand in
       the way. Declining answers them all. */
    if ((decision === 'accept' || decision === 'reject') && answered.length && !allSeen(decision === 'accept' ? answered : related, body?.seen)) {
      const all = everything(project, epic)
      return {
        status: 409,
        body: { ok: false, changed: true, error: LOOK_AGAIN, paper: readPaper(epic, project), proposals: all.proposals, ...reviewFacts(all.review, project, epic) },
      }
    }

    /* What became of a suggestion could not be kept: it would come back once the file could be read, decided already. */
    const trouble = related.some((p) => (p.kind ?? 'staged') === 'staged') ? storeTrouble(project, epic) : null
    if (trouble && (decision === 'accept' || decision === 'reject')) {
      const all = everything(project, epic)
      return { status: 409, body: { ok: false, error: `Nothing was answered. ${trouble}`, proposals: all.proposals, ...reviewFacts(all.review, project, epic) } }
    }

    /*
     * An answer the disk did not fit: nothing was written, and nothing is lost by it. The suggestions
     * are measured against the text as it is now, which finds each where its words are, and the ones
     * that cannot be are kept as out of date and named (#90). They used to be dropped here, in words
     * nobody could look up afterwards. It is not accepted on this press either: the person has not
     * seen it where it now sits.
     */
    const leftWaiting = (ids: readonly string[], status: number, why: string, stale: boolean, edited = false): Reply => {
      settled(project, epic)
      const all = everything(project, epic)
      const now = all.proposals.filter((p) => ids.includes(p.id))
      const out = now.filter((p) => p.held)
      const one = ids.length === 1
      const said = out.length
        ? `Nothing was accepted. ${out.length === 1 ? 'A suggestion' : `${out.length} suggestions`} could not be found in the text as it is now and ${out.length === 1 ? 'is' : 'are'} out of date: ${out.map(outOfDateSaid).join('; ')}. ${out.length === 1 ? 'It is' : 'They are'} kept and listed, and can be cancelled.`
        : stale
          ? `The file changed on disk since this page read it. Nothing was accepted; the suggestion${one ? ' now sits' : 's now sit'} on the text as it is${edited ? ', and your edit is still here to accept again' : ': look at it, and accept it again'}.`
          : `${why} Nothing was accepted, and the suggestion${one ? ' is' : 's are'} still waiting.`
      return { status, body: { ok: false, error: said, stale, paper: readPaper(epic, project), proposals: all.proposals, ...reviewFacts(all.review, project, epic) } }
    }

    /* A change found in the files themselves, not a staged suggestion: accepting
       it moves the baseline (in git, stages it) and cancelling puts the
       baseline's text back. See `review.ts`. */
    if (!proposalById(project, epic, id)) {
      const ctx = ctxOf(project, epic)
      const found = ctx ? reviewOf(ctx).changes.find((c) => c.id === id) : null
      if (ctx && found) {
        if (decision !== 'accept' && decision !== 'reject') return bad('A change is accepted or cancelled, and this said neither.')
        const done = decision === 'accept' ? acceptChange(ctx, id) : cancelChange(ctx, id, body?.confirm === true)
        if (done.ok) answerMates(decision === 'accept' ? 'accept' : 'reject')
        const all = everything(project, epic)
        if (!done.ok) {
          return {
            status: 409,
            body: {
              ok: false,
              error: done.why,
              ...('needsConfirm' in done && done.needsConfirm ? { needsConfirm: true } : {}),
              paper: readPaper(epic, project),
              proposals: all.proposals,
              ...reviewFacts(all.review, project, epic),
            },
          }
        }
        return ok({
          ok: true,
          paper: readPaper(epic, project),
          proposals: all.proposals,
          ...reviewFacts(all.review, project, epic),
          said: decision === 'accept'
            ? `Accepted${done.count > 1 ? ` ${done.count} changes` : ''}${all.review?.mode === 'git' ? ' and staged in git' : ''}.`
            : `Cancelled${done.count > 1 ? ` ${done.count} changes` : ''}: the earlier text is back.`,
        })
      }
    }

    const notThere = (): Reply => {
      const all = everything(project, epic)
      return {
        status: 404,
        body: { ok: false, changed: true, error: ['There is no suggestion by that name waiting here.', storeTrouble(project, epic)].filter(Boolean).join(' '), proposals: all.proposals, ...reviewFacts(all.review, project, epic) },
      }
    }

    /* Rejecting writes nothing, and this is the line that says so: the file is
       never opened. A rejected suggestion leaves the paper byte-identical
       because there is no path from here to a filesystem call at all. */
    if (decision === 'reject') {
      const one = proposalById(project, epic, id)
      if (!one) return notThere()
      /* A group is answered as one: half a move is not a change anybody asked for. */
      for (const member of groupOf(project, epic, one)) decline(member.id)
      answerMates('reject')
      const after = everything(project, epic)
      /* `tells`: whether an agent session is there to be told — the page says so on its Undo line, and says nothing it cannot keep. */
      return ok({ ok: true, proposals: after.proposals, ...reviewFacts(after.review, project, epic), undoes: declinedHere, tells: declinedHere.some((one) => filerOf(one) !== null) })
    }

    if (decision !== 'accept') return bad('A suggestion is accepted or rejected, and this said neither.')

    const proposal = proposalById(project, epic, id)
    if (!proposal) return notThere()

    /* The author's own wording, where they changed the proposed text before
       accepting. `replaces` is id -> the whole replacement for what the agent
       quoted (the window the person saw and edited, not the narrowed middle);
       `replace` is shorthand for the suggestion `id` names. A value equal to
       what the agent proposed is not an edit. */
    const given: Record<string, string> = {}
    if (body?.replaces && typeof body.replaces === 'object') {
      for (const [k, v] of Object.entries(body.replaces as Record<string, unknown>)) {
        if (typeof v === 'string' && v.length <= MAX_TEXT && !v.includes('\0')) given[k.slice(0, 80)] = v
      }
    }
    if (typeof body?.replace === 'string' && body.replace.length <= MAX_TEXT && !body.replace.includes('\0')) {
      given[id] = body.replace
    }
    const edited = (m: Proposal) => Object.hasOwn(given, m.id) && given[m.id] !== (m.asked?.replace ?? m.text)

    let members = groupOf(project, epic, proposal)
    if (members.some((m) => m.held)) {
      return {
        status: 409,
        body: {
          ok: false,
          error:
            'The text this suggestion was about changed since it was suggested, so it is held back: applying it would be a guess. '
            + 'Cancel it, or ask the agent to revise it.',
          stale: true,
          proposals: listOf(project, epic),
        },
      }
    }
    const ranges = new Map<string, { from: number; to: number; text: string }>()
    const adjusted = members.some(edited)
    let was = proposal.was
    if (adjusted) {
      /* Measured against the disk FIRST, so the author's words are laid over
         the text as it is now — or refused in words, with nothing accepted. */
      settled(project, epic)
      const again = proposalById(project, epic, id)
      if (!again) return notThere()
      members = groupOf(project, epic, again)
      /* Any of them, not only the one that was written in: where the others were drawn is a guess now. */
      if (members.some((m) => m.held)) return leftWaiting(members.map((m) => m.id), 409, '', true, true)
      was = again.was
      const source = readSource(epic, again.file, project)
      for (const m of members) {
        if (!edited(m)) continue
        const worked = m.asked && source !== null ? propose(source, m.asked.find, given[m.id]!) : null
        if (!worked || 'why' in worked) {
          return bad(
            `${worked && 'why' in worked ? worked.why : 'That suggestion cannot be adjusted.'} Nothing was accepted.`,
            409,
          )
        }
        ranges.set(m.id, { from: worked.from, to: worked.to, text: worked.text })
      }
    }
    const edits = members.map((m) => ranges.get(m.id) ?? { from: m.from, to: m.to, text: m.text })
    const stamps = new Set(members.map((m) => `${m.file}\0${m.was}`))
    if (stamps.size !== 1) return leftWaiting(members.map((m) => m.id), 409, '', true, adjusted)
    const lead = members.find((m) => m.id === id) ?? members[0]!

    /* The last look before anything is written, of every member and by its own words: the whole passage it quotes
       stands where its change goes. A hash says the file is the one that was measured and not that this was; what
       does not stand there is measured again, and not accepted on this press. */
    const bytesBefore = sourceBytes(epic, lead.file, project)
    if (bytesBefore && hashOf(bytesBefore) === was) {
      const lies = members.filter((m) => !ranges.has(m.id) && !standsIn(m, bytesBefore))
      if (lies.length) return leftWaiting(members.map((m) => m.id), 409, 'The text it quotes is not where it was: look at it again.', false, adjusted)
    }
    const run = runsTogether(members.map((m, i) => ({ ...edits[i]!, passage: passageOf(m) })))
    if (run) {
      return leftWaiting(members.map((m) => m.id), 409, `Two of these changes touch, and one quotes words the other changes: together they would write “${run}”. Decline them, or ask the agent to make them one.`, false, adjusted)
    }

    /* Known to stop the paper compiling, of exactly what would be written (#90): not on the first press.
       `anyway` is the person's second, with that said. Every way of accepting comes through here. */
    if (body?.anyway !== true) {
      const check = checkOf(project, epic, edits.map((one) => ({ file: lead.file, ...one })), members.length > 1 ? 'these changes' : 'this change')
      if (check?.state === 'breaks') {
        const all = everything(project, epic)
        return {
          status: 409,
          body: { ok: false, breaks: true, error: `Not accepted yet. ${check.says}`, says: check.says, proposals: all.proposals, ...reviewFacts(all.review, project, epic) },
        }
      }
    }

    const keyBefore = textKey(project, epic)
    const beforeText = readSource(epic, lead.file, project)
    const written =
      members.length === 1
        ? writeRange(epic, { file: lead.file, from: edits[0]!.from, to: edits[0]!.to, text: edits[0]!.text, was }, project)
        : writeRanges(epic, { file: lead.file, was, edits }, project)
    if (!written.ok) {
      /*
       * A refused suggestion stays, and is measured again. It used to be dropped, on the argument that
       * one which cannot be applied is not a decision anybody can make; but most that were refused
       * here COULD be, a moment later, against the file as it then was, and the ones that could not
       * went without being listed anywhere. See `leftWaiting`.
       */
      return leftWaiting(members.map((m) => m.id), written.stale ? 409 : 400, written.why, written.stale, adjusted)
    }
    if (bytesBefore) {
      noteAccept(project, epic, {
        ids: members.map((m) => m.id),
        file: lead.file,
        before: bytesBefore,
        after: written.hash,
        batch: str(body?.batch, 80) || null,
        from: keyBefore,
        to: textKey(project, epic),
      })
    }
    for (const m of members) {
      settle(project, epic, m.id, 'accepted', edited(m) ? { editedByAuthor: true, final: given[m.id] } : {})
    }
    answerMates('accept')
    /*
     * Accepting a suggestion applies it and moves the baseline by it (in git:
     * stages it). It does NOT commit.
     *
     * It used to commit, one commit per accepted suggestion, by path — which
     * was right while "what is saved" was the measure. The measure is now what
     * has been ACCEPTED, and a commit by path takes the whole working file,
     * with whatever else is waiting for review in it. Committing is the
     * Commit item's, and it commits what was accepted, with the reasons.
     */
    const ctxNow = ctxOf(project, epic)
    const afterText = readSource(epic, lead.file, project)
    if (ctxNow && beforeText !== null && afterText !== null) {
      afterWrite(
        ctxNow,
        lead.file,
        beforeText,
        afterText,
        members.map((m) => ({
          id: m.id,
          why: m.why,
          filer: m.by,
          old: edited(m) ? (m.asked?.find ?? m.was_text) : m.was_text,
          new: edited(m) ? given[m.id]! : m.text,
          by: 'author' as const,
          ...(edited(m) ? { adjusted: true } : {}),
        })),
      )
    }
    /* The rest are moved onto the text that was just written, or looked for in it: see `carry`. */
    const lost = bytesBefore ? carryAll(project, epic, { file: lead.file, was, edits, before: bytesBefore, after: withRanges(bytesBefore, edits) }, written.hash) : []
    return ok({
      ok: true,
      paper: readPaper(epic, project),
      proposals: listOf(project, epic),
      /* Two sentences that can both be true — a suggestion went out of date
         AND the commit was refused — and the reader needs both. Joined
         rather than one overwriting the other. */
      said: [adjusted ? 'Accepted with your changes.' : 'Accepted.', outOfDateBecause(lost.map(outOfDateSaid))].filter((one) => one.length > 0).join(' '),
    })
  }

  /*
   * The person's own settings and notes about the changes waiting for review.
   *
   * Ticketed, like every write, and NOT on the MCP door: no tool there reaches
   * any of these. `auto` is the Auto accept checkbox, remembered per project
   * and epic on this machine. `why` writes the reason beside a change (the
   * author's own words, or an edit of the filer's). `uncommit` cancels one of
   * the changes accepted lately, putting the old words back in the file and in
   * the baseline.
   */
  if (path === '/api/review' && method === 'POST') {
    const refused = unticketed(ticket)
    if (refused) return refused
    const epic = str(query.get('epic'), MAX_SLUG)
    if (!isEpic(epic)) return bad('that is not an epic name')
    const project = projectOf(str(query.get('project'), MAX_PROJECT))
    if (project === null) return { status: 409, body: { ok: false, error: NOWHERE, project: null } }
    const ctx = ctxOf(project, epic)
    if (!ctx) return bad('There is no paper for that epic in this project.', 404)
    const action = str(body?.action, 20)
    let said = ''
    if (action === 'auto') {
      setAuto(ctx, body?.on === true)
      said = body?.on === true ? 'Changes are accepted as they arrive; what is waiting now is left for you.' : ''
    } else if (action === 'jump') {
      setJump(ctx, body?.on === true)
    } else if (action === 'why') {
      const id = str(body?.id, 80)
      const why = typeof body?.why === 'string' ? body.why.replace(/\s+/g, ' ').trim().slice(0, MAX_WHY) : ''
      const staged = proposalById(project, epic, id)
      if (staged) {
        const found = findInProject(project, id)
        const refused = found ? setWhy(project, found.epic, id, why) : null
        if (refused) return bad(refused, 409)
      } else if (!setReason(ctx, id, why)) {
        return bad('There is no change by that name waiting here.', 404)
      }
    } else if (action === 'decline-reason') {
      /* Give, change or clear the reason on a suggestion the person declined. */
      const id = str(body?.id, 80)
      const reason = cleanReason(body?.reason)
      if (reason === null) return bad(`A reason for declining is plain text of at most ${MAX_DECLINE_REASON} characters.`)
      const done = setDeclinedReason(project, epic, id, reason)
      if (!done.ok) return bad(done.why, 404)
      if (reason) reasonsGiven(project, epic, done.changed)
      said = reason ? 'The reason is kept with the decision.' : 'The reason is cleared.'
    } else if (action === 'undecline') {
      /* Undo, in the seconds after Decline: what that press declined waits again, and nobody is told. */
      const ids = Array.isArray(body?.ids) ? body.ids.slice(0, 50).map((one: unknown) => str(one, 80)).filter(Boolean) : []
      if (!ids.length) return bad('Nothing was named to undo.')
      let back = 0
      let why = ''
      /* One of a group puts back the group: the others are then not there to undo, which is no refusal. */
      for (const one of ids) {
        const done = undoDecline(project, epic, one)
        if (done.ok) back += done.ids.length
        else why = done.why
      }
      if (!back) return bad(why, 409)
      said = back === 1 ? 'Not declined: the suggestion is waiting again.' : `Not declined: the ${back} suggestions are waiting again.`
    } else if (action === 'uncommit') {
      const n = typeof body?.n === 'number' ? body.n : Number(body?.n)
      const done = cancelAccepted(ctx, n)
      if (!done.ok) return bad(done.why, 409)
      said = 'That change is cancelled: the earlier words are back.'
    } else if (action === 'undo') {
      /* Put back exactly what the last accept changed, and only over the file it left (`took.ts`). */
      const done = undoAccept(project, epic, typeof body?.n === 'number' ? body.n : Number(body?.n))
      if (!done.ok) return bad(done.why, 409)
      said = done.count > 1 ? `The last ${done.count} accepted changes are cancelled: the file is as it was before them.` : 'The last accepted change is cancelled: the file is as it was before it.'
    } else return bad('That is not something this door does.')
    const all = everything(project, epic)
    return ok({ ok: true, paper: readPaper(epic, project), proposals: all.proposals, ...reviewFacts(all.review, project, epic), said })
  }

  /*
   * Commit whatever has changed under this paper: what the Save button presses.
   *
   * ## Save does not write the file, because the file is already written
   *
   * Typing in the reader goes to `/api/edit` on blur or Enter, through the
   * ticketed write path, and lands in the `.tex` immediately. That is not an
   * implementation detail to be tidied away behind a Save button — it is the
   * property the whole module rests on. Nothing here is cached, `readPaper`
   * opens the file every time, and the author may be in a real editor with the
   * same file open. Buffering edits in the page until somebody pressed Save
   * would mean this app holding a second, newer copy of a paper it has spent
   * its life refusing to hold, and would reintroduce exactly the divergence
   * `store.ts` opens by arguing against.
   *
   * So Save means what it means for a document already on disk in a repository:
   * COMMIT what has changed since the last commit. The write path is untouched.
   *
   * ## It commits the paper, not only what this page typed
   *
   * The pathspec is the paper's directory, so a chapter the author edited in
   * their real editor five minutes ago goes in too. That is right rather than
   * sloppy: those bytes are part of the paper's state at the moment somebody
   * said "save this", and a commit that deliberately left them out would be a
   * commit whose tree does not match anything that ever existed on disk. The
   * message says only that the paper was saved, and claims nothing about where
   * the changes came from — see `saveMessage`.
   *
   * Nothing to commit answers `ok: true` with a sentence saying so. Pressing
   * Save on an unchanged paper is not a fault, and a 400 would draw an error
   * over somebody's paper for doing nothing wrong.
   */
  if (path === '/api/save' && method === 'POST') {
    const refused = unticketed(ticket)
    if (refused) return refused
    const epic = str(query.get('epic'), MAX_SLUG)
    if (!isEpic(epic)) return bad('that is not an epic name')
    const project = projectOf(str(query.get('project'), MAX_PROJECT))
    if (project === null) return { status: 409, body: { ok: false, error: NOWHERE, project: null } }
    const dir = paperRoot(epic, project)
    if (!dir) return bad('There is no paper for that epic in this project.', 404)

    /* Two baselines, two commits. Where the paper is tracked in git, what is
       committed is what was ACCEPTED (staged): a change still waiting for
       review is not in it. Without a tracked paper there is nothing staged to
       speak of, and the commit is of the paper's files as they are, as it
       always was. */
    const ctx = ctxOf(project, epic)
    const staged = ctx !== null && isGitBacked(ctx)
    const waiting = ctx ? reviewOf(ctx).changes.length : 0
    /* The paper's own folders and nothing else of the folder it is in: on the tree that is `.kehikot/`. */
    const scope = scopeOf(epic, project)
    const where = staged ? standingStaged(dir, scope ?? ['.']) : standing(dir, scope)
    if (where.at === 'nogit') {
      return ok({
        ok: true,
        committed: false,
        said: `${dir} is not inside a git repository, so there is no history to save this paper to.`,
      })
    }
    if (where.at !== 'ready') {
      const none = staged && where.at === 'clean'
        ? waiting
          ? `Nothing has been accepted since the last commit: ${waiting} change${waiting === 1 ? ' is' : 's are'} still waiting for review.`
          : 'Nothing has changed since the last commit.'
        : aboutCommit(where)
      return ok({ ok: true, committed: false, said: none })
    }
    const message = saveMessage(epic, where.files)
    const reasons = acceptedBody(project, epic)
    const body = [message.body, reasons].filter(Boolean).join('\n\n')
    const made = staged ? commitStaged(dir, message.subject, body, scope ?? ['.']) : commitPaper(dir, message.subject, body, scope)
    if (made.at === 'committed') markCommitted(project, epic)
    const left = staged && waiting
      ? ` ${waiting} change${waiting === 1 ? ' is' : 's are'} still waiting for review and stay${waiting === 1 ? 's' : ''} uncommitted.`
      : ''
    return ok({ ok: true, committed: made.at === 'committed', said: aboutCommit(made) + left })
  }

  /*
   * Whether there is anything to commit, and whether a commit would work at all.
   *
   * The Save button reads this. It is a READ — it takes no lock, it changes
   * nothing, and it is ungated like every other read here for the reason
   * `/api/proposals` gives: it says less about this machine than `/api/paper`
   * already does.
   *
   * Three answers rather than a boolean, because "nothing has changed" and
   * "this repository will not take a commit" are different things to draw. A
   * button greyed out for the first means the paper is saved; greyed out for
   * the second it means the paper is NOT saved and nothing here is going to
   * save it, which a person has to be told in words.
   */
  if (path === '/api/uncommitted' && method === 'GET') {
    const epic = str(query.get('epic'), MAX_SLUG)
    if (!isEpic(epic)) return bad('that is not an epic name')
    const project = projectOf(str(query.get('project'), MAX_PROJECT))
    /* No project is not an error on a read, the same as `/api/proposals`: there
       is nowhere to have changed anything, so nothing is waiting. The page
       polls this and a refusal every four seconds would be a container that
       looks broken while a reader has simply not opened a project. */
    return ok(uncommittedAnswer(project, epic))
  }

  /*
   * Both of the above in one answer, with a tag, for a page that keeps up with a paper (2.8.0).
   *
   * The page used to ask `/api/proposals` and `/api/uncommitted` every four seconds each, and every
   * one of those made this server ask the host whether the project was a project. Now it asks this
   * when this server says something moved (`/api/watch`, `watch.ts`) and when that stream (re)opens,
   * naming the tag of what it holds: a `since` that is still the tag is answered `{ ok, same: true,
   * tag }`, a few bytes, and nothing else is sent. The tag is a hash of the whole answer, so
   * anything either half would have said differently is a different tag.
   */
  if (path === '/api/changes' && method === 'GET') {
    const epic = str(query.get('epic'), MAX_SLUG)
    if (!isEpic(epic)) return bad('that is not an epic name')
    const project = projectOf(str(query.get('project'), MAX_PROJECT))
    /* 409 without a project, as `/api/paper` and `/api/proposals` (#88). */
    if (project === null) return { status: 409, body: { ok: false, error: NOWHERE, project: null } }
    const now = changesOf(project, epic)
    if (str(query.get('since'), 64) === now.tag) return ok({ ok: true, same: true, tag: now.tag })
    return ok({ ...now.body, tag: now.tag })
  }

  if (path === '/api/figure' && method === 'GET') {
    /*
     * The only door here that answers with something other than JSON, and the
     * only one that reads a file the paper did not `\\include`.
     *
     * The reading view used to draw a dashed box with a filename in it for
     * every figure, and the comment explaining why said serving the image would
     * mean "a door that reads arbitrary files out of somebody else's tree and
     * answers them with a guessed content type". That is the right objection
     * and it is answered rather than overruled: the file must be one the paper
     * itself named (`Paper.figures`), the type is a constant looked up by
     * extension in `store.ts` rather than guessed, SVG and PDF are refused
     * outright, and `confine` still stands underneath all three.
     *
     * `nosniff` and a `default-src 'none'` policy ride along because a browser
     * that decides for itself what these bytes are would undo the third check
     * on its own.
     */
    const epic = str(query.get('epic'), MAX_SLUG)
    if (!isEpic(epic)) return bad('that is not an epic name')
    const file = str(query.get('file'), MAX_PATH)
    if (!file) return bad('which figure')
    /* The project rides on the `<img src>` the reader's browser fetches, the
       same as on every other read. It has to: a figure is confined to its
       paper's root and there is no root without a project. This is the door
       that used to work with no project at all — because there was a directory
       in the environment — and the one where forgetting to pass it would look
       like every image in a paper being broken. */
    const figure = readFigure(epic, file, projectOf(str(query.get('project'), MAX_PROJECT)))
    /* One refusal for "no such paper", "the paper does not name that file" and
       "this app will not serve that kind of file", for the reason every other
       refusal here is undifferentiated: a reply that distinguished them would
       report what is on this disk. */
    if (!figure) return bad('that paper does not name a figure by that name', 404)
    return bytes(figure)
  }

  if (path === '/api/source' && method === 'GET') {
    const epic = str(query.get('epic'), MAX_SLUG)
    if (!isEpic(epic)) return bad('that is not an epic name')
    const file = str(query.get('file'), MAX_PATH) || 'main.tex'
    const source = readSource(epic, file, projectOf(str(query.get('project'), MAX_PROJECT)))
    if (source === null) return bad('that paper does not name a file by that name', 404)
    return ok({ ok: true, epic, file, source, hash: hashesOf(epic, projectOf(str(query.get('project'), MAX_PROJECT)))?.[file] ?? null })
  }

  if (path === '/api/templates' && method === 'GET') return ok({ ok: true, templates: templateList() })

  /*
   * Where the build stands: which engine, whether one is running, what the
   * last run said, and which PDF — if any — is the last that compiled.
   *
   * A read, so no ticket, and it compiles nothing. The page asks this when it
   * opens so that the PDF from the last session is on screen before the first
   * compile of this one has finished.
   */
  if (path === '/api/build' && method === 'GET') {
    const epic = str(query.get('epic'), MAX_SLUG)
    if (!isEpic(epic)) return bad('that is not an epic name')
    const status = buildStatus(epic, projectOf(str(query.get('project'), MAX_PROJECT)))
    if (!status) return bad('There is no paper for that epic in this project.', 404)
    return ok({ ok: true, build: status })
  }

  /*
   * The compiler this module can fetch: what it would download, from where,
   * into which folder, what is already there, and how far an install has got.
   *
   * A read, so no ticket. It downloads nothing and looks nothing up — every
   * figure in it is a literal in `compile/toolchain.ts` or a file's presence.
   */
  if (path === '/api/toolchain' && method === 'GET') return ok({ ok: true, toolchain: installer().status() })

  /*
   * Start the download, or stop it.
   *
   * ## Ticketed, and for a stronger reason than a compile is
   *
   * This is the one door here that makes the machine fetch a program from the
   * network and keep it. Nothing but a person pressing the button on this
   * process's own page may open it: not something on this machine that found
   * the port, not a page on another origin — which cannot read the ticket, for
   * the reasons at the head of this file — and not an agent. There is no MCP
   * tool for it and there must not be one: a tool that installs software is
   * not a tool a paper-reading door should carry.
   *
   * ## What a caller can choose is which pieces, and nothing else
   *
   * `pieces` is `tectonic` and/or `biber`, and anything else in it is dropped.
   * There is no address, version or path in the request: what is fetched and
   * where it goes is the table's and the server's.
   *
   * It answers AT ONCE with the status. While `running` is true the page
   * follows `/api/toolchain/events` (`compile/install.ts`), which sends the
   * status as it moves; a request held open for a hundred megabytes is a
   * request a proxy, a sleep or a reload would cut, and a stream that drops is
   * reopened and sent the status again.
   */
  if (path === '/api/toolchain/install' && method === 'POST') {
    const refused = unticketed(ticket)
    if (refused) return refused
    const asked = Array.isArray(body?.pieces) ? body.pieces : []
    const pieces = asked.filter((one): one is PieceId => one === 'tectonic' || one === 'biber')
    const tools = installer()
    if (!tools.status().supported) return bad('There is no compiler this module can fetch for this kind of machine.', 409)
    return ok({ ok: true, toolchain: tools.install(pieces) })
  }

  if (path === '/api/toolchain/cancel' && method === 'POST') {
    const refused = unticketed(ticket)
    if (refused) return refused
    return ok({ ok: true, toolchain: installer().cancel() })
  }

  /*
   * Where the build of one picked selection stands: `files`, the picked files
   * of the paper as a JSON list. A read, like `/api/build`, and it compiles nothing —
   * the page asks it on opening so that a part's PDF from the last session is
   * on screen at once. `part` is null when none of the files named is a file
   * of this paper.
   */
  if (path === '/api/part' && method === 'GET') {
    const epic = str(query.get('epic'), MAX_SLUG)
    if (!isEpic(epic)) return bad('that is not an epic name')
    const project = projectOf(str(query.get('project'), MAX_PROJECT))
    if (!buildStatus(epic, project)) return bad('There is no paper for that epic in this project.', 404)
    let named: unknown = null
    try {
      named = JSON.parse(str(query.get('files'), 200 * MAX_PATH) || '[]')
    } catch {
      return bad('`files` is the picked files as a JSON list')
    }
    return ok({ ok: true, part: partStatus(epic, project, pickedFiles(named)) })
  }

  /* The last PDF that compiled, as bytes. `build` on the address is only a
     cache key for the browser; what is served is always the one that stands.
     `part` asks for one selection's own PDF, by the key `/api/part` gave. */
  if (path === '/api/pdf' && method === 'GET') {
    const epic = str(query.get('epic'), MAX_SLUG)
    if (!isEpic(epic)) return bad('that is not an epic name')
    const pdf = readPdf(epic, projectOf(str(query.get('project'), MAX_PROJECT)), partOf(query))
    if (!pdf) return bad('that paper has no compiled PDF yet', 404)
    return bytes({ bytes: pdf.bytes, type: 'application/pdf' })
  }

  /*
   * Between the source and the PDF, both ways, through SyncTeX.
   *
   * `file` and `line` (and `to`) ask where source lines came out; `page`, `x`
   * and `y` — PDF points from the top-left of the page — ask which line a point
   * came from. Answered from the last GOOD build, which is the PDF on screen,
   * and the answer names that build so a page showing a newer one can tell.
   *
   * `part` says the PDF on screen is one selection's own (`/api/part`): the
   * question is then asked of THAT build's table, and a page in the answer or
   * the question is a sheet of that PDF.
   */
  if (path === '/api/sync' && method === 'GET') {
    const epic = str(query.get('epic'), MAX_SLUG)
    if (!isEpic(epic)) return bad('that is not an epic name')
    const project = projectOf(str(query.get('project'), MAX_PROJECT))
    const number = (name: string) => {
      const raw = query.get(name)
      return raw === null || raw.trim() === '' ? NaN : Number(raw)
    }
    if (query.has('page')) {
      const page = number('page')
      const x = number('x')
      const y = number('y')
      if (!Number.isInteger(page) || page < 1 || !Number.isFinite(x) || !Number.isFinite(y)) return bad('that is not a point on a page')
      const found = syncReverse(epic, project, page, x, y, partOf(query))
      return ok({ ok: true, found })
    }
    const file = str(query.get('file'), MAX_PATH)
    const line = number('line')
    const to = query.has('to') ? number('to') : line
    if (!file || !Number.isInteger(line) || line < 1 || !Number.isInteger(to) || to < 1) return bad('that is not a line of a file')
    return ok({ ok: true, found: syncForward(epic, project, file, line, to, partOf(query)) })
  }

  /* An unknown path under `/api/` is ours to refuse rather than Vite's to try
     and serve as a source file. Anything else is not ours at all. */
  if (path.startsWith('/api/')) return bad('not here', 404)
  return null
}

/**
 * The doors that cannot answer at once.
 *
 * `answer` is synchronous, and that is worth keeping: every door in it reads a
 * file or writes one and is done, and its tests call it and look at what came
 * back. A compile is the one thing here that takes seconds and runs another
 * program, so it has a door of its own shape rather than making every other
 * door return a promise. `vite.config.ts` asks this first and `answer` second.
 *
 * ## `POST /api/compile`
 *
 * Ticketed, although it writes nothing into the project: it runs a program on
 * this machine, and "something on this machine that guessed the port" should
 * not be able to keep an engine busy. It resolves when the paper has settled —
 * see `compile` in `compile/build.ts` for what a newer request does to an
 * older one — and always with the build's status, whether or not a PDF came
 * out, because a failed compile is an answer and not an error of this door.
 *
 * ## `POST /api/part`
 *
 * The same, for the picked parts' files compiled on their own: `files` in the
 * body, the paper's own names. It answers with BOTH statuses, because making a
 * part may have meant compiling the whole paper first — `full` asks for that
 * when the whole paper is not of the text on disk, `force` whatever stands.
 * See `compilePart`.
 */
export function laterAt(
  method: string,
  path: string,
  query: URLSearchParams,
  body: Record<string, unknown> | null,
  ticket: string | null = null,
): Promise<Reply> | null {
  if ((path !== '/api/compile' && path !== '/api/part') || method !== 'POST') return null
  const refused = unticketed(ticket)
  if (refused) return Promise.resolve(refused)
  const epic = str(query.get('epic'), MAX_SLUG)
  if (!isEpic(epic)) return Promise.resolve(bad('that is not an epic name'))
  const project = projectOf(str(query.get('project'), MAX_PROJECT))
  if (project === null) return Promise.resolve({ status: 409, body: { ok: false, error: NOWHERE, project: null } })
  if (path === '/api/part') {
    return compilePart(epic, project, pickedFiles(body?.files), { full: body?.full === true, force: body?.force === true }).then((made) =>
      made ? ok({ ok: true, build: made.build, part: made.part }) : bad('There is no paper for that epic in this project.', 404),
    )
  }
  return compile(epic, project).then((status) =>
    status ? ok({ ok: true, build: status }) : bad('There is no paper for that epic in this project.', 404),
  )
}

/** The picked files a request names: strings, bounded in number and length. Which of them are files of the paper is `build.ts`'s to say. */
function pickedFiles(named: unknown): string[] {
  if (!Array.isArray(named)) return []
  return named.filter((one): one is string => typeof one === 'string' && one.length > 0 && one.length <= MAX_PATH).slice(0, 200)
}

/** The selection a request says is on screen, or null for the whole paper. Its shape is checked where it is used. */
function partOf(query: URLSearchParams): string | null {
  return str(query.get('part'), 32) || null
}

/**
 * The project's tree of spaces, asked of the host for every request that names a project on the tree
 * (`learnTree`), so the store reads the one paper in the tree's order as the host says it now; and, the
 * first time, the project's papers moved into that one paper (`moveIntoTree`). Nothing for a project
 * not on the tree.
 */
async function onTree(project: string): Promise<void> {
  const at = await learnTree(project)
  /* Compiled once moved, so the person sees at once whether the one paper compiles (a clash left out may be why not). */
  if (at && moveIntoTree(project, at).outcome === 'moved') void compile(PROJECT_PAPER, project)
}

/**
 * Every door, asked of the host first.
 *
 * `answerAt` and `laterAt` work on a project path as written; this decides which path that is. A
 * project is its id, not its folder: a path a caller learnt may be one the project has left, or one
 * that is somebody else's now. So the project a caller names — `project` in a tool call or in a
 * page request's query — is put to the host (`resolveDoorProject`), and the doors are only given the
 * path it vouched for. A refusal is the shared sentence, in this door's own refusal shape; with no
 * host to ask, nothing is read and nothing is written. A request that names no project is the
 * doors' own business: they already say what to pass.
 */
export async function answer(
  method: string,
  path: string,
  query: URLSearchParams,
  body: Record<string, unknown> | null,
  ticket: string | null = null,
): Promise<Reply | null> {
  const through = (q: URLSearchParams, b: Record<string, unknown> | null): Promise<Reply | null> | Reply | null =>
    laterAt(method, path, q, b, ticket) ?? answerAt(method, path, q, b, ticket)
  const refusal = (why: string): Reply => ({ status: 409, body: { ok: false, error: why, project: null } })

  if (path === '/mcp' && method === 'POST' && body && body.method === 'tools/call') {
    const params = (body.params ?? {}) as { name?: unknown; arguments?: unknown }
    const args = params.arguments && typeof params.arguments === 'object' ? { ...(params.arguments as Record<string, unknown>) } : {}
    if (!Object.hasOwn(TOOLS, String(params.name ?? '')) || !doorContext(args).project) return answerAt(method, path, query, body, ticket)
    const at = await resolveDoorProject(args)
    if (!at.ok) return { status: 200, body: { jsonrpc: '2.0', id: body.id ?? null, result: { content: [{ type: 'text', text: at.why }], isError: true } } }
    vouched(at.path, at.id, at.movedFrom)
    await onTree(at.path)
    delete args.projectPath
    /* On the tree the project has one paper, whichever epic was said or none (`paperKey`), and the space a
       call names (`space`, or the older `epic`/`part`; Root when none) is which part of it the call is about. */
    const tree = treeOf(at.path)
    if (tree) {
      const space = doorSpaceOf(args, tree.tree)
      if (!space.ok) return { status: 200, body: { jsonrpc: '2.0', id: body.id ?? null, result: { content: [{ type: 'text', text: space.why }], isError: true } } }
      args.space = space.ids
    }
    const epic = paperKey(args.epic, at.path)
    if (epic !== null) args.epic = epic
    const reply = answerAt(method, path, query, { ...body, params: { ...params, arguments: { ...args, project: at.path } } }, ticket)
    if (at.movedFrom) {
      const result = (reply?.body as { result?: { content?: { type: string; text: string }[] } } | null)?.result
      result?.content?.push({ type: 'text', text: DOOR_PROJECT_SAYS.followed(at.movedFrom, at.path) })
    }
    return reply
  }

  const named = query.get('project')
  if (path.startsWith('/api/') && named?.trim() && (method === 'GET' || !unticketed(ticket))) {
    const at = await resolveDoorProject(named)
    if (!at.ok) return refusal(at.why)
    vouched(at.path, at.id, at.movedFrom)
    await onTree(at.path)
    const asked = new URLSearchParams(query)
    asked.set('project', at.path)
    const epic = paperKey(query.get('epic'), at.path)
    if (epic !== null) asked.set('epic', epic)
    const reply = await through(asked, body)
    if (at.movedFrom && reply && typeof reply.body === 'object' && reply.body && (reply as { raw?: unknown }).raw === undefined) {
      return { ...reply, body: { ...reply.body, said: DOOR_PROJECT_SAYS.followed(at.movedFrom, at.path) } }
    }
    return reply
  }
  return through(query, body)
}

export { MANIFEST }
