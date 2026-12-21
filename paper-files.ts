import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { onBoundary } from './latex/edit.ts'
import { filesOf } from './src/lib/files.ts'
import { paperRoot } from './paper-layout.ts'
import { isEpic, confine } from './paper-path.ts'
import { MAX_TEX_BYTES, hashOf } from './paper-model.ts'
import { readPaper, hashesOf } from './read-paper.ts'


/**
 * The image types this app will hand back, and the two it deliberately will not.
 *
 * The content type is looked up here rather than sniffed or guessed from the
 * bytes, because a guessed type is how a file that is not what it claims gets
 * executed as what it claims. A file whose extension is not in this table is
 * not served at all — the reading view keeps showing its filename in a box,
 * which is what it did for every figure before this door existed.
 *
 * SVG is absent on purpose and it is the interesting omission. An SVG is a
 * document, it can carry `<script>`, and this app serves it from
 * `127.0.0.1:7870` — the same origin as its own `/api`. A paper that included a
 * hostile SVG would get script execution against this module's origin, which is
 * precisely the origin `manifest.ts` argues so carefully for keeping.
 *
 * PDF is absent for a duller reason and one honest one. `<img>` cannot draw it,
 * so serving it would mean an `<object>` or an iframe — an embedded viewer on
 * this origin, which is the same hazard as the SVG with a bigger attack
 * surface. The thesis on this machine has one PDF figure and three PNGs; the
 * PDF keeps its filename box, and that is a visible, explicable gap rather than
 * a silent one.
 */
const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}

/** A bound on one image, for the reason `MAX_TEX_BYTES` exists. */
const MAX_IMAGE_BYTES = 16_000_000

export interface Figure {
  bytes: Uint8Array
  type: string
}

/**
 * One image, if the paper named it and this app is willing to draw it.
 *
 * Four checks, and each one is load-bearing:
 *
 *  1. `isEpic` on the slug, as everywhere.
 *  2. The file must appear in the paper's own `figures` list — see the comment
 *     there. This is the check that stops the door being a file server.
 *  3. The extension must be in `IMAGE_TYPES`, so the type sent is a constant in
 *     this file and never a function of the bytes.
 *  4. `confine` against the paper's own root, which is what catches a
 *     `\includegraphics{../../../.ssh/id_rsa.png}` and a symlink pointing out
 *     of the tree. Check 2 already makes that hard — the author would have to
 *     have written it into their own paper — but this is a typo threat model
 *     more than a hostile one, and the fence costs a line.
 */
export function readFigure(epic: string, file: string, project: string | null): Figure | null {
  const paper = readPaper(epic, project)
  if (!paper) return null
  if (!paper.figures.includes(file)) return null
  const dot = file.lastIndexOf('.')
  const type = dot === -1 ? undefined : IMAGE_TYPES[file.slice(dot).toLowerCase()]
  if (!type) return null
  const root = paperRoot(epic, project)
  if (!root) return null
  const path = confine(root, file)
  if (!path) return null
  try {
    if (statSync(path).size > MAX_IMAGE_BYTES) return null
    return { bytes: readFileSync(path), type }
  } catch {
    return null
  }
}

/**
 * The raw source of one file of one paper.
 *
 * Only reachable over the MCP door, and only for a file the paper itself named
 * — `readPaper` records them in `files` and this checks against that list
 * rather than against the filesystem. The difference matters: a check against
 * the filesystem would let an agent name any `.tex` under the epic's directory,
 * including a scratch file the author never included, and "what does the paper
 * say" would quietly become "what is lying around next to it".
 */
export function readSource(epic: string, file: string, project: string | null): string | null {
  const paper = readPaper(epic, project)
  if (!paper) return null
  if (!filesOf(paper).includes(file)) return null
  const root = paperRoot(epic, project)
  if (!root) return null
  const path = confine(root, file)
  if (!path) return null
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** The same file's bytes, as they are on the disk. */
export function sourceBytes(epic: string, file: string, project: string | null): Buffer | null {
  const root = paperRoot(epic, project)
  const path = root && Object.hasOwn(hashesOf(epic, project) ?? {}, file) ? confine(root, file) : null
  try {
    return path ? readFileSync(path) : null
  } catch {
    return null
  }
}

/** One replacement asked for: which file, which bytes, what goes there. */
export interface Edit {
  /** Relative to the paper's root, and it must be a file the paper names. */
  file: string
  /** Byte offsets into that file. `from === to` is an insertion. */
  from: number
  to: number
  /** What goes there. Empty is a deletion, which is an ordinary edit. */
  text: string
  /** What the caller believed that file was — `Paper.hashes[file]`. */
  was: string
}

export type Written =
  | { ok: true; bytes: number; hash: string }
  /**
   * A refusal, with `stale` set when the reason was that the file moved.
   *
   * The flag is not decoration: staleness is the one refusal the page must ACT
   * on rather than only report. Every other refusal here means "that edit was
   * not allowed" and the paper on screen is still right; stale means the paper
   * on screen is out of date, so the page has to re-read before it draws
   * anything else. One boolean is cheaper and steadier than parsing a sentence.
   */
  | { ok: false; why: string; stale: boolean }

/**
 * Replace one byte range in one file of one paper.
 *
 * ## The narrowest write that answers the question
 *
 * One file, one contiguous range, one replacement, and no way to name a second.
 * There is no create, no delete, no rename and no move. The reason is the one
 * `startPaper` gives for having no force flag: a door that cannot do a thing
 * does not have to be careful about when it does it, and the things ruled out
 * here are the ones with no undo.
 *
 * ## Concurrency, which is the part that can destroy work
 *
 * Nothing in this module is cached, on purpose, because a paper is being edited
 * WHILE this is running — the author may be in a real editor, an agent may be
 * rewriting a chapter, and a second container may be sending an edit of its
 * own. That is stated at the top of this file as a virtue of the READS, and it
 * is the whole hazard of the writes: every offset a caller holds was derived
 * from a version of the file, and applying it to a different version does not
 * fail. It succeeds, splicing text into the middle of a sentence somebody else
 * wrote, and the reader watching this app sees a paragraph that has gone subtly
 * wrong with nothing on screen saying why.
 *
 * So an edit carries `was`, the hash of the file as the caller last read it —
 * `Paper.hashes[file]`, handed out by `readPaper` — and this re-reads and
 * compares before it touches anything. A different hash means no write and a
 * sentence saying the file moved.
 *
 * The check is deliberately over the WHOLE FILE and not over the replaced
 * range. Range-local checking — "are the bytes I am about to replace still the
 * bytes I saw?" — is the guard the program this was extracted from had
 * (`expectedText`), it is cheaper, and it is not enough: an edit ABOVE the
 * range shifts everything below it, so the old offsets now name different text
 * which may happen to match the quote, and even when it does not, an edit whose
 * offsets are stale is an edit in the wrong place. The hash asks the only
 * question with a safe answer: is this the document those offsets were measured
 * against?
 *
 * The cost is stated rather than hidden: a paper being written in an editor
 * with autosave will refuse edits from this page until the page re-reads. That
 * is the correct trade, it costs one round trip to recover from, and the
 * alternative is a corruption nobody notices for a week.
 *
 * ## The ends have to be real places in a real file
 *
 * `from` and `to` are bytes and they arrive over the wire. They are checked to
 * be whole numbers, in order, inside the file, and on UTF-8 character
 * boundaries — see `onBoundary`. That last one is not paranoia: a cut through
 * the middle of an `ä` writes two half-characters into a file that had none,
 * and this codebase has already lost a bug to characters and bytes being
 * confused for one another (`inBytes`, in the parser).
 *
 * ## What may be written: text, and that is the whole rule now
 *
 * This used to refuse any replacement holding one of LaTeX's special
 * characters, and any range that covered one. That fence belonged to the view
 * this door served: prose drawn from the source, typed into in place, where a
 * `%` written back as itself comments out the rest of a line and the reader
 * could not see that it had. That view is gone. The page shows the `.tex`
 * itself and a suggestion is shown as a diff of the `.tex` itself, so what is
 * about to be written is exactly what the person is looking at — and a door
 * that refused `\cite{…}` would be refusing the edit an author most often
 * wants to accept. What is still refused is a NUL byte, which no `.tex` holds
 * and which is how a binary gets written through a text door.
 *
 * ## Written by rename, so a failure leaves the old file standing
 *
 * `writeFileSync` truncates and then writes, so a process killed between the
 * two leaves an empty or half-written thesis. The bytes go to a temporary file
 * beside the real one and are renamed over it, which is atomic within a
 * filesystem: either the whole new file is there or the whole old one is. The
 * mode is copied across, so a file somebody had made read-only for themselves
 * does not come back wearing this process's umask.
 *
 * ## Two writers, one way of writing
 *
 * `writeRange` splices a range — it is what accepting a suggestion does — and
 * `writeFile` replaces the whole text, which is what saving from the editor
 * does. They share `opened`, which is every check that is about the FILE, and
 * `put`, which is the rename. Neither can create, and neither can be aimed at a
 * file the paper does not name.
 */
export function writeRange(epic: string, edit: Edit, project: string | null): Written {
  const no = (why: string, stale = false): Written => ({ ok: false, why, stale })
  const file = opened(epic, edit.file, edit.was, project)
  if ('why' in file) return no(file.why, file.stale)
  const { path, bytes } = file

  const { from, to, text } = edit
  if (!Number.isInteger(from) || !Number.isInteger(to)) return no('That is not a byte range.')
  if (from < 0 || to < from || to > bytes.length) return no('That range is not inside the file.')
  if (!onBoundary(bytes, from) || !onBoundary(bytes, to)) {
    return no('That range cuts a character in half, so it does not name a place in this file.')
  }
  if (typeof text !== 'string') return no('There is nothing to write there.')
  if (text.includes('\0')) return no('That text holds a NUL byte, which a .tex file does not.')

  const replacement = Buffer.from(text, 'utf8')
  /* A no-op is refused rather than performed. Writing identical bytes moves the
     file's mtime, wakes every watcher on it, and invalidates the hash every
     other reader of this paper is holding, in order to change nothing. */
  if (bytes.subarray(from, to).equals(replacement)) return no('That edit changes nothing.')

  return put(path, Buffer.concat([bytes.subarray(0, from), replacement, bytes.subarray(to)]))
}

/**
 * Several ranges of one file, in ONE write: all of them or none.
 *
 * What accepting a group of suggestions is. Every range is checked against the
 * file as it is (the hash, the character boundaries, no two overlapping, no
 * NUL) before a single byte is spliced, and the result is renamed over the
 * file once, so there is no state of the file with part of a move applied.
 */
export function writeRanges(
  epic: string,
  edit: { file: string; was: string; edits: { from: number; to: number; text: string }[] },
  project: string | null,
): Written {
  const no = (why: string, stale = false): Written => ({ ok: false, why, stale })
  const file = opened(epic, edit.file, edit.was, project)
  if ('why' in file) return no(file.why, file.stale)
  const { path, bytes } = file
  if (!edit.edits.length) return no('There is nothing to write there.')
  const ordered = [...edit.edits].sort((a, b) => a.from - b.from || a.to - b.to)
  let last = -1
  let changed = false
  for (const one of ordered) {
    if (!Number.isInteger(one.from) || !Number.isInteger(one.to)) return no('That is not a byte range.')
    if (one.from < 0 || one.to < one.from || one.to > bytes.length) return no('That range is not inside the file.')
    if (!onBoundary(bytes, one.from) || !onBoundary(bytes, one.to)) {
      return no('That range cuts a character in half, so it does not name a place in this file.')
    }
    if (one.from < last) return no('Two of the changes cover the same words, so they cannot all apply.')
    last = one.to
    if (typeof one.text !== 'string' || one.text.includes('\0')) return no('That text holds a NUL byte, which a .tex file does not.')
    if (!bytes.subarray(one.from, one.to).equals(Buffer.from(one.text, 'utf8'))) changed = true
  }
  if (!changed) return no('That edit changes nothing.')
  const parts: Buffer[] = []
  let at = 0
  for (const one of ordered) {
    parts.push(bytes.subarray(at, one.from), Buffer.from(one.text, 'utf8'))
    at = one.to
  }
  parts.push(bytes.subarray(at))
  return put(path, Buffer.concat(parts))
}

/**
 * Replace the whole text of one file of one paper: what Save in the editor does.
 *
 * ## The whole file, guarded by what it was
 *
 * An editor holds a whole document, so it sends a whole document. The guard is
 * the same one a range has: `was`, the hash of the file as the editor last
 * read it. If the file on disk no longer hashes to that — the author saved from
 * another editor, an agent rewrote a paragraph, `git checkout` changed branch —
 * NOTHING is written and the answer says the file moved. A whole-file write is
 * the one that would otherwise lose the most: it does not splice into somebody
 * else's change, it erases it.
 *
 * What the page does with that refusal is its own business and it is a real
 * choice — take the disk's version, or keep what was typed — so this returns
 * `stale` and leaves the deciding to a person.
 *
 * ## An unchanged file is a success, not a refusal
 *
 * Saving text identical to what is on disk writes nothing and answers `ok`
 * with the hash it already had. `writeRange` refuses a no-op because a range
 * that changes nothing is a caller's mistake; a Save that changes nothing is a
 * person pressing ⌘S out of habit, and an error for that would be noise.
 */
export function writeFile(epic: string, edit: { file: string; text: string; was: string }, project: string | null): Written {
  const no = (why: string, stale = false): Written => ({ ok: false, why, stale })
  const file = opened(epic, edit.file, edit.was, project)
  if ('why' in file) return no(file.why, file.stale)
  if (typeof edit.text !== 'string') return no('There is nothing to write there.')
  if (edit.text.includes('\0')) return no('That text holds a NUL byte, which a .tex file does not.')
  const next = Buffer.from(edit.text, 'utf8')
  if (next.length > MAX_TEX_BYTES) return no('That is more than this program will write into one .tex file.')
  if (next.equals(file.bytes)) return { ok: true, bytes: next.length, hash: edit.was }
  return put(file.path, next)
}

/** The bytes of one file of the paper put back exactly, and only over the file it was taken to be (`was`): what cancelling an accepted change is. */
export function restoreFile(epic: string, file: string, bytes: Buffer, was: string, project: string | null): Written {
  const at = opened(epic, file, was, project)
  if ('why' in at) return { ok: false, why: at.why, stale: at.stale }
  return put(at.path, bytes)
}

/**
 * Every check that is about the file rather than about what is being put in it.
 *
 * The epic is a slug; the file is one the PAPER names, not merely one on disk;
 * it resolves inside the paper's root; it exists, is a file and is not
 * enormous; and it still hashes to what the caller says it read.
 */
function opened(
  epic: string,
  named: string,
  was: string,
  project: string | null,
): { path: string; bytes: Buffer } | { why: string; stale: boolean } {
  const no = (why: string, stale = false) => ({ why, stale })
  if (!isEpic(epic)) return no('That is not an epic name.')
  const paper = readPaper(epic, project)
  if (!paper) return no('There is no paper for that epic in this project.')
  /* The rule `readSource` applies, for the reason it gives: a check against the
     filesystem would let a caller name any `.tex` under the epic's directory,
     so "correct the paper" would quietly become "write to whatever is lying
     around beside it". A file the paper does not include is not the paper. */
  if (!filesOf(paper).includes(named)) {
    return no(`This paper does not name a file called “${named}”. It is made of: ${filesOf(paper).join(', ')}`)
  }
  const root = paperRoot(epic, project)
  if (!root) return no('There is no paper for that epic in this project.')
  const path = confine(root, named)
  if (!path) return no('That file is not inside this paper.')

  /* It never creates, and this is where that is enforced. `existsSync` alone
     would not be the check: a directory exists too, and `writeFileSync` onto
     one throws out of a request handler rather than answering. */
  let bytes: Buffer
  try {
    const found = statSync(path)
    if (!found.isFile()) return no('That is not a file.')
    if (found.size > MAX_TEX_BYTES) return no('That file is too large for this program to rewrite.')
    bytes = readFileSync(path)
  } catch {
    /* Undifferentiated, like every other refusal in this file: "it is not
       there", "it cannot be read" and "it is not a file" told apart is a way of
       asking this door what exists. */
    return no('That file could not be read.')
  }

  if (typeof was !== 'string' || was.length === 0) {
    return no('An edit has to say which version of the file it was measured against.', true)
  }
  if (hashOf(bytes) !== was) {
    return no(`${named} has changed on disk since this page read it. Nothing was written.`, true)
  }
  return { path, bytes }
}

/** The bytes, to a temporary beside the file and renamed over it. Whole new file or whole old one, never part of either. */
function put(path: string, next: Buffer): Written {
  /* Beside the file rather than under `/tmp`, because a rename is only atomic
     within one filesystem and a paper's folder may be on a different one. The
     name carries this process's pid and a random tail so that two writers
     cannot choose the same scratch file. */
  const scratch = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`
  try {
    writeFileSync(scratch, next, { mode: statSync(path).mode })
    renameSync(scratch, path)
  } catch (error) {
    /* The real file is untouched on either failure — that is what the temporary
       is for — so all that is left is not to litter. */
    try {
      rmSync(scratch, { force: true })
    } catch {
      /* Nothing to do and nothing to say: the edit has already failed, and a
         leftover `.tmp` is not the thing the person needs to hear about. */
    }
    return { ok: false, why: `That could not be written: ${(error as Error).message}`, stale: false }
  }
  return { ok: true, bytes: next.length, hash: hashOf(next) }
}
