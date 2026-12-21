import { createHash } from 'node:crypto'
import { type Block } from './latex/parse.ts'


/**
 * How much of one file will be read.
 *
 * The parser is linear in the source and the papers here are tens of
 * kilobytes, so this is a bound and not a budget. It exists because the
 * directory is somebody else's and a `main.tex` that is actually a 4GB core
 * dump should produce a refusal rather than an out-of-memory in a dev server.
 */
export const MAX_TEX_BYTES = 4_000_000

/** How deep an `\input` inside an `\input` is followed. A thesis is three; a loop is caught before this by name. */
export const MAX_INCLUDE_DEPTH = 8

/** One epic's paper, as little as `list_papers` needs to name it. */
export interface PaperBrief {
  epic: string
  /** `\title{…}` from the preamble, when it says one. Never invented. */
  title: string | null
  /** How many `.tex` files the paper is made of, main included. */
  files: number
  bytes: number
}

/** A block, plus which file it came out of — offsets are per-file. */
export type PlacedBlock = Block & { file: string }

export interface Paper {
  epic: string
  /**
   * The directory `main.tex` sits in, absolute, on this machine.
   *
   * ## Why a page needs the root at all
   *
   * Every offset in this structure is per-file and every `file` on a block is
   * RELATIVE to this — `chapters/2_bridge.tex` — which is right for everything
   * inside this app: the fence in `confine` resolves against the root, the
   * reader draws the relative name, and nothing here has to care where the
   * folder is.
   *
   * It stops being enough the moment the page says where somebody is pointing
   * to anybody else. The protocol is explicit that a `passage.path` should be
   * ABSOLUTE, because that is the only spelling two modules can agree on
   * without sharing a root, and it is right: a notes module handed
   * `chapters/2_bridge.tex` would have to guess which of the eleven projects on
   * this machine that is relative to, and a guess that lands on the wrong
   * project's identically-named chapter is worse than no answer.
   *
   * So the root travels with the paper, and the page joins the two. It is the
   * root this app was CONFIGURED with — an environment variable somebody set on
   * purpose — and never anything a reader typed, so publishing it discloses
   * where the operator put their papers and nothing else.
   */
  dir: string
  title: string | null
  author: string | null
  /** Every block in reading order, `\include` expanded in place. */
  blocks: PlacedBlock[]
  /** The headings, flattened, for the section list. */
  outline: { id: string; level: number; text: string }[]
  /** Every file that was opened, in the order it was reached. */
  files: string[]
  /**
   * What each of those files WAS when this read opened it, as a hash.
   *
   * ## This is the field the write door stands on
   *
   * Every offset in this structure describes the bytes that were on disk at the
   * moment of this read. A page holding this paper and asking to replace bytes
   * 4120–4380 of a chapter is making a claim that is only true of that version
   * of the file, and this is the evidence it sends back to prove which version
   * it meant — see `writeRange`, which refuses when the file no longer hashes
   * to what the caller was given.
   *
   * ## Why a hash and not `sourceLength`
   *
   * `ParsedDocument.sourceLength` exists and its comment says "for staleness
   * checks", and it is not enough. Length is blind to every edit that does not
   * change it, and the edits this module has to survive are exactly those: an
   * author fixing a typo in a real editor, an agent rewriting a sentence, this
   * app's own door writing four characters over four other characters from a
   * second container. Two of those are same-length rewrites almost by
   * construction — a spelling correction usually is — and a length check would
   * wave every one of them through and splice into a file whose bytes had moved
   * underneath the offsets.
   *
   * SHA-256 over the file's bytes, which costs microseconds on the tens of
   * kilobytes a paper actually is, and the collision this would need in order
   * to be wrong is not something a text editor produces by accident.
   *
   * Keyed by the same relative path as `files`, so the two cannot describe
   * different sets, and computed from the bytes as read rather than from the
   * decoded string, so nothing in the round trip through UTF-16 can make a file
   * hash differently here than it does at the door.
   */
  hashes: Record<string, string>
  /** Every `\includegraphics` target the paper names, in document order. */
  figures: string[]
  /**
   * How each file but `main.tex` is pulled in: by which file, with which
   * command, and under the name that command was given.
   *
   * It is what decides whether a picked part can be compiled on its own:
   * LaTeX's `\includeonly` filters the files `main.tex` pulls in with
   * `\include`, and no others (`compile/part.ts`). `as` is the argument as it
   * was written, because `\includeonly` matches it letter for letter.
   */
  pulls: Record<string, Pull>
  /** `main.tex` narrows itself with an `\includeonly` of its own, which would overrule one given from outside. */
  narrowsItself: boolean
  /**
   * The files of the paper's other builds — another root beside `main.tex`, such as a submission's
   * `main_tuni.tex`, and what it names (`othersOf`). Not in the reading view; a file of the paper for
   * everything else: opened, suggested about, written and reviewed like one. In `hashes` too.
   */
  others: string[]
  /**
   * Which build each of `others` is of: the root that reaches it (`main_tuni.tex` for its
   * abstracts, and for itself). What the page says beside a change to one, so that a suggestion on a
   * file the PDF on show does not print is told apart, and not taken for one that went missing.
   * Optional: a paper read by an older server, or built in a test, says nothing of it.
   */
  builds?: Record<string, string>
  /**
   * Preamble lines that clashed when a project's papers were moved into its one paper on the tree of
   * spaces, as the frame still lists them for the person to settle (`clashesIn`): each one as it was
   * written, with the paper it came from. Empty when there are none, or none are left. Optional, like `builds`.
   */
  clashes?: string[]
}


/** The first line of the block in a frame that lists the preamble lines to settle; written by the move (`move.ts`). */
export const CLASHES_BEGIN = '% Kehikot: these preamble lines clashed when the papers were moved into one. Settle each, then delete this block.'
/** Its last line. */
export const CLASHES_END = '% Kehikot: end of the lines to settle.'

/**
 * The lines a frame still lists to settle: everything between `CLASHES_BEGIN` and `CLASHES_END`, without
 * the comment mark. The person settles them by editing the frame and deleting the block; the Inbox item
 * that asks for it stands as long as the block does.
 */
export function clashesIn(source: string): string[] {
  const lines = source.split('\n').map((line) => line.trimEnd())
  const from = lines.indexOf(CLASHES_BEGIN)
  if (from === -1) return []
  const to = lines.indexOf(CLASHES_END, from + 1)
  return lines
    .slice(from + 1, to === -1 ? undefined : to)
    .map((line) => line.replace(/^%\s?/, ''))
    .filter((line) => line.trim() !== '')
}


export interface Pull {
  by: string
  with: string
  as: string
}

/**
 * What a file was, as one comparable string.
 *
 * Spelled once, because the read and the write both compute it and a hash
 * computed two ways is not a check — it is a check that passes until somebody
 * changes one of the two.
 */
export function hashOf(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}
